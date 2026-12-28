/**
 * LAWOSS Rust core, WP 1.2 wiring (docs/rust/PORTING.md): CZ/SK deadline selection and calculation
 * (`lawoss/deadlines/compute.ts`) through the same WebAssembly module and the same switch as WP 1.1.
 *
 * LAWOSS_RUST_DEADLINES = off (default) | shadow | rust. The functions are synchronous like the
 * TypeScript ones they replace; until `prepareRustCzsk()` has loaded the module they use TypeScript.
 * The legal gate is unchanged: rule packs and holiday sets are still the checksum-verified TS
 * catalogue, Rust only receives them; `selectRule` must agree on the rule id or the TS pack is used.
 */
import { calculate as calculateTs, selectRule as selectRuleTs } from "../deadlines/compute.js";
import { fingerprint } from "../deadlines/hash.js";
import type { Calculation, CalculationInput, HolidaySet, RulePack, Uncertainty } from "../deadlines/types.js";
import { callWasm, loadRustDeadlines, rustDeadlineMode, rustDeadlinesLoaded, type RustDeadlineMode } from "./deadlines.js";

export type CzskMismatch = { fn: "load" | "selectRule" | "calculate"; ruleId?: unknown; ts: unknown; rust: unknown };
const warn = (m: CzskMismatch) => console.warn(`[lawoss-rust] czsk mismatch ${JSON.stringify(m)}`);
let report = warn;
/** Tests can capture mismatch reports. */
export function setCzskMismatchReporter(fn = warn) { report = fn; }
let modeOverride: RustDeadlineMode | null = null;
/** Tests only. */
export function setCzskMode(mode: RustDeadlineMode | null) { modeOverride = mode; }
const mode = () => modeOverride ?? rustDeadlineMode();
const safeReport = (m: CzskMismatch) => { try { report(m); } catch { /* never breaks a calculation */ } };

/** Await before synchronous use so the Rust engine is active from the first call (no-op when off). */
export async function prepareRustCzsk(): Promise<void> {
  const selected = mode();
  if (selected === "off") return;
  try {
    await loadRustDeadlines();
  } catch (error) {
    if (selected === "rust") throw error;
    safeReport({ fn: "load", ts: null, rust: { crash: String(error) } });
  }
}

type Selected = { ok: { id: string } } | { uncertainty: Uncertainty };
export function selectRule(input: CalculationInput, catalogue: readonly RulePack[]): RulePack | Uncertainty {
  const m = mode();
  if (m === "off" || !rustDeadlinesLoaded()) return selectRuleTs(input, catalogue);
  let rust: Selected | { crash: string };
  try { rust = callWasm("lawoss_czsk_select", { input, catalogue }) as Selected; } catch (e) { rust = { crash: String(e) }; }
  const ts = selectRuleTs(input, catalogue);
  const tsView = "code" in ts ? { uncertainty: ts } : { ok: { id: ts.id } };
  if (fingerprint(tsView) !== fingerprint(rust)) { safeReport({ fn: "selectRule", ruleId: input.ruleId, ts: tsView, rust }); return ts; }
  // Same decision; the rule object always comes from the verified TS catalogue.
  return ts;
}

export function calculate(input: CalculationInput, rule: RulePack, holidays: HolidaySet): Calculation {
  const m = mode();
  if (m === "off" || !rustDeadlinesLoaded()) return calculateTs(input, rule, holidays);
  let rust: { ok: Calculation } | { crash: string };
  try { rust = callWasm("lawoss_czsk_calculate", { input, rule, holidays }) as { ok: Calculation }; } catch (e) { rust = { crash: String(e) }; }
  if (m === "rust" && "ok" in rust) return rust.ok;
  const ts = calculateTs(input, rule, holidays);
  if (!("ok" in rust) || fingerprint(rust.ok) !== fingerprint(ts)) safeReport({ fn: "calculate", ruleId: rule.id, ts, rust });
  return ts;
}
