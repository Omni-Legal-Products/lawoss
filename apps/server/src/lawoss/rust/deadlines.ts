/**
 * LAWOSS Rust core, phase 1 (docs/rust/PLAN.md, ADR 0029 proposal).
 *
 * Runs the Rust port of calendar/deadline-rules.ts compiled to WebAssembly. One portable artifact
 * for every desktop platform, no native addon, verified by SHA-256 before instantiation.
 *
 * LAWOSS_RUST_DEADLINES:
 *   unset | "off" | "0"  TypeScript only (default until ADR 0029 is accepted).
 *   "shadow"             TypeScript stays authoritative; Rust runs alongside and mismatches are logged.
 *   "rust" | "1"         Rust result is returned; the reviewed calculate.mjs hash check still applies.
 */
import { createHash } from "node:crypto";
import { ApiError } from "../../errors.js";

export type RustDeadlineMode = "off" | "shadow" | "rust";
export type RustOutcome =
  | { ok: Record<string, unknown> & { deadlineDay: string; cutoff: string; trace: string[] } }
  | { error: { kind: "invalid" | "refused" | "date"; status: number; code: string; message: string } };

export function rustDeadlineMode(env: NodeJS.ProcessEnv = process.env): RustDeadlineMode {
  const value = env.LAWOSS_RUST_DEADLINES?.trim().toLowerCase();
  if (value === "shadow") return "shadow";
  if (value === "rust" || value === "1") return "rust";
  return "off";
}

type Exports = {
  memory: WebAssembly.Memory;
  lawoss_alloc(len: number): number;
  lawoss_free(ptr: number, len: number): void;
  lawoss_calculate_deadline(ptr: number, len: number): number;
  lawoss_czsk_select(ptr: number, len: number): number;
  lawoss_czsk_calculate(ptr: number, len: number): number;
};
let instance: Exports | null = null;
let loading: Promise<void> | null = null;
/**
 * Loads the ~0.9 MB embedded module on first use only, so `off` mode (the default) costs nothing at
 * import time. Measured: a static import slowed calendar/skills.test.ts past its 5 s timeout.
 */
export function loadRustDeadlines(): Promise<void> {
  // Calendar and CZ/SK requests share the same cold start. Allow retry after a transient failure.
  return loading ??= initializeRustDeadlines().catch(error => {
    loading = null;
    throw error;
  });
}

async function initializeRustDeadlines(): Promise<void> {
  const { DEADLINE_WASM_BASE64, DEADLINE_WASM_SHA256 } = await import("./deadlines-wasm.generated.js");
  const bytes = Buffer.from(DEADLINE_WASM_BASE64, "base64");
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== DEADLINE_WASM_SHA256) throw new Error(`LAWOSS Rust deadlines: WebAssembly hash mismatch (${hash}).`);
  const module = await WebAssembly.compile(bytes);
  instance = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
}
function wasm(): Exports {
  if (!instance) throw new Error("LAWOSS Rust deadlines: call loadRustDeadlines() first.");
  return instance;
}

/** True once the module is instantiated (synchronous callers fall back to TypeScript before that). */
export function rustDeadlinesLoaded(): boolean { return instance !== null; }

/** Calculate with the Rust engine (after `loadRustDeadlines`). Legal refusals come back as `error`, never thrown. */
export function calculateDeadlineRust(input: unknown): RustOutcome {
  return callWasm("lawoss_calculate_deadline", input) as RustOutcome;
}

/** Generic JSON call into the module; `entry` is one of the exported JSON functions. */
export function callWasm(entry: "lawoss_calculate_deadline" | "lawoss_czsk_select" | "lawoss_czsk_calculate", input: unknown): unknown {
  const w = wasm(), data = Buffer.from(JSON.stringify(input), "utf8");
  const ptr = w.lawoss_alloc(data.length);
  new Uint8Array(w.memory.buffer, ptr, data.length).set(data);
  const out = w[entry](ptr, data.length);
  const len = new DataView(w.memory.buffer).getUint32(out, true);
  try {
    return JSON.parse(Buffer.from(w.memory.buffer, out + 4, len).toString("utf8"));
  } finally {
    w.lawoss_free(out, len + 4);
  }
}

type Comparable = { kind: "ok"; value: unknown } | { kind: "error"; value: unknown };
function comparableTs(run: () => unknown): { outcome: Comparable; result?: unknown; error?: unknown } {
  try {
    const result = run() as Record<string, unknown>;
    return { result, outcome: { kind: "ok", value: pick(result) } };
  } catch (error) {
    const e = error as { status?: unknown; code?: unknown; message?: unknown };
    return { error, outcome: { kind: "error", value: { status: e?.status, code: e?.code, message: e?.message } } };
  }
}
function pick(r: Record<string, unknown>) {
  return { skill: r.skill, version: r.version, rule: r.rule, deadlineDay: r.deadlineDay, cutoff: r.cutoff, timeZone: r.timeZone, trace: r.trace, sources: r.sources };
}
function comparableRust(o: RustOutcome): Comparable {
  return "ok" in o ? { kind: "ok", value: pick(o.ok) } : { kind: "error", value: { status: o.error.status, code: o.error.code, message: o.error.message } };
}

export type ShadowReport = { rule?: unknown; ts: Comparable; rust: Comparable | { kind: "crash"; value: string } };
const warn = (r: ShadowReport) => console.warn(`[lawoss-rust] deadline mismatch ${JSON.stringify(r)}`);
let report = warn;
/** Tests can capture mismatch reports. */
export function setShadowReporter(fn = warn) { report = fn; }

/**
 * Wraps the TypeScript calculation. `input` must already be schema-parsed (defaults applied).
 */
export async function withRustDeadline(input: unknown, typescript: () => unknown, mode: RustDeadlineMode = rustDeadlineMode()): Promise<unknown> {
  if (mode === "off") return typescript();
  if (mode === "rust") {
    await loadRustDeadlines();
    const outcome = calculateDeadlineRust(input);
    if ("ok" in outcome) return outcome.ok;
    throw new ApiError(outcome.error.status, outcome.error.code, outcome.error.message);
  }
  const ts = comparableTs(typescript);
  let rust: ShadowReport["rust"];
  try {
    await loadRustDeadlines();
    rust = comparableRust(calculateDeadlineRust(input));
  }
  catch (error) { rust = { kind: "crash", value: String(error) }; }
  if (JSON.stringify(ts.outcome) !== JSON.stringify(rust)) {
    try { report({ rule: (input as { rule?: unknown })?.rule, ts: ts.outcome, rust }); } catch { /* Reporting never breaks a calculation. */ }
  }
  if ("error" in ts) throw ts.error;
  return ts.result;
}
