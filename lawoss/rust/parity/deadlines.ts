/**
 * Parity harness: TypeScript deadline-rules.ts (oracle) vs. the Rust port.
 * Run through `lawoss/rust/parity/run.sh` after installing the locked server dependencies.
 * Deterministic corpus (seeded LCG) over every day of 2020–2035 plus out-of-range probes.
 */
import { spawnSync } from "node:child_process";
import { calculateDeadline } from "../../../apps/server/src/calendar/deadline-rules.ts";

const [rustBin, perDayArg] = process.argv.slice(2);
const perDay = Number(perDayArg ?? 6);
let seed = 0x1a2b3c4d;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const maybe = <T,>(p: number, v: T): T | undefined => (rnd() < p ? v : undefined);
const day = (d: Date) => d.toISOString().slice(0, 10);
const shift = (s: string, n: number) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return day(d); };

const regions = ["BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH", "XX"];
const deRules = ["de-zpo-period", "de-bgb-event", "de-bgb-beginning", "de-zpo-517", "de-zpo-520"];
const units = ["days", "weeks", "months", "years"];
const durations = [1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 28, 30, 60, 90, 365];

function deCase(t: string) {
  const rule = pick(deRules), appeal = rule === "de-zpo-517" || rule === "de-zpo-520";
  return {
    rule, triggerDate: t, region: maybe(0.97, pick(regions)), source: "parity",
    duration: maybe(0.95, pick(durations)), unit: maybe(0.95, pick(units)),
    appliesFinalDayAdjustment: maybe(0.8, rnd() < 0.7), municipality: maybe(0.3, pick(["Augsburg", "München", "Nürnberg", ""])),
    catholicMunicipality: maybe(0.5, rnd() < 0.5), localCorpusChristi: maybe(0.5, rnd() < 0.5),
    pronouncementDate: appeal ? maybe(0.95, shift(t, -Math.floor(rnd() * 170))) : undefined,
    judgmentComplete: appeal ? maybe(0.95, rnd() < 0.9) : undefined, supplementaryJudgment: maybe(0.1, true),
    extensionGrantedDate: maybe(0.1, shift(t, Math.floor(rnd() * 120))), extensionSource: maybe(0.1, "Court order"),
    additionalHolidays: maybe(0.1, [shift(t, 3)]), holidaySource: maybe(0.15, "Official list"),
    courtClosedDates: maybe(0.03, [shift(t, 2)]), specialRuleOrOrder: maybe(0.02, true),
  };
}
function ewCase(t: string) {
  return {
    rule: "ew-cpr-clear-days", triggerDate: t, source: "parity", duration: maybe(0.97, pick(durations)), unit: maybe(0.1, pick(units)),
    direction: maybe(0.6, pick(["after", "before"])), endIsEvent: maybe(0.9, rnd() < 0.3),
    filing: maybe(0.95, pick(["service", "court-office", "electronic"])), cutoffTime: maybe(0.9, pick(["16:00", "12:00", "23:59"])),
    courtClosedDates: maybe(0.1, [shift(t, 1), shift(t, 2)]), holidaySource: maybe(0.15, "Court notice"),
    timeZone: maybe(0.05, pick(["Europe/London", "Europe/Berlin"])),
  };
}
function usCase(t: string) {
  const triggerType = maybe(0.95, pick(["service", "event"]));
  return {
    rule: "us-frcp-6-days", triggerDate: t, source: "parity", duration: maybe(0.97, pick(durations)), unit: maybe(0.05, pick(units)),
    direction: maybe(0.5, pick(["after", "before"])), court: maybe(0.97, "SDNY"), triggerType,
    serviceMethod: maybe(triggerType === "event" ? 0.1 : 0.95, pick(["electronic", "personal", "mail", "clerk", "consented-other"])),
    courtCalendarConfirmed: maybe(0.95, rnd() < 0.95), holidaySource: maybe(0.95, "Court calendar"),
    timeZone: maybe(0.97, pick(["America/New_York", "America/Los_Angeles", "America/Chicago", "Pacific/Honolulu", "Not/AZone"])),
    filing: maybe(0.95, pick(["electronic", "court-office", "service"])), cutoffTime: maybe(0.6, pick(["17:00", "23:59", "00:00", "02:30"])),
    stateHolidays: maybe(0.2, [shift(t, 1)]), courtClosedDates: maybe(0.05, [shift(t, 2)]),
  };
}
const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const inputs: Record<string, unknown>[] = [];
for (let d = new Date("2019-12-20T00:00:00Z"); d <= new Date("2036-01-10T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
  const t = day(d);
  for (let i = 0; i < perDay; i++) inputs.push(clean(pick([deCase, deCase, ewCase, usCase])(t)));
}

type Outcome = { ok?: { deadlineDay: string; cutoff: string; timeZone: string; skill: string; trace: string[]; input: unknown }; error?: { kind: string; code?: string; message: string } };
function ts(input: unknown): Outcome {
  try { return { ok: calculateDeadline(input) as Outcome["ok"] }; }
  catch (e: any) {
    if (e?.name === "ZodError") return { error: { kind: "invalid", message: "zod" } };
    if (e?.status === 422) return { error: { kind: "refused", code: e.code, message: e.message } };
    return { error: { kind: "date", message: e?.message ?? String(e) } };
  }
}

const started = performance.now();
const expected = inputs.map(ts);
const tsMs = performance.now() - started;
const rustStart = performance.now();
let actual: Outcome[];
if (rustBin === "--wasm") {
  // The exact artifact the server ships (apps/server/src/lawoss/rust/deadlines-wasm.generated.ts).
  const { calculateDeadlineRust, loadRustDeadlines } = await import("../../../apps/server/src/lawoss/rust/deadlines.ts");
  await loadRustDeadlines();
  actual = inputs.map(i => calculateDeadlineRust(i) as Outcome);
} else {
  const run = spawnSync(rustBin, { input: inputs.map(i => JSON.stringify(i)).join("\n"), maxBuffer: 1 << 30 });
  if (run.status !== 0) throw new Error(`Rust binary failed: ${run.stderr}`);
  actual = run.stdout.toString().trim().split("\n").map(l => JSON.parse(l));
}
const rustMs = performance.now() - rustStart;
if (actual.length !== inputs.length) throw new Error(`Rust returned ${actual.length} lines for ${inputs.length} inputs`);

const tally = { ok: 0, refused: 0, invalid: 0, date: 0 };
const diffs: string[] = [];
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted((v as any)[k])])) : v;
const describe = (o: Outcome) => o.ok ? JSON.stringify({ day: o.ok.deadlineDay, cutoff: o.ok.cutoff, zone: o.ok.timeZone, skill: o.ok.skill, trace: o.ok.trace, input: sorted(o.ok.input) })
  : JSON.stringify({ kind: o.error!.kind, code: o.error!.code, message: o.error!.kind === "invalid" ? "" : o.error!.message });
inputs.forEach((input, i) => {
  const e = expected[i], a = actual[i];
  tally[(e.ok ? "ok" : e.error!.kind) as keyof typeof tally]++;
  if (describe(e) !== describe(a)) diffs.push(`#${i} ${JSON.stringify(input)}\n  ts:   ${describe(e)}\n  rust: ${describe(a)}`);
});
console.log(`cases=${inputs.length} ${JSON.stringify(tally)} ts=${tsMs.toFixed(0)}ms rust(${rustBin === "--wasm" ? "wasm" : "native process"} incl. JSON)=${rustMs.toFixed(0)}ms`);
if (diffs.length) { console.log(`DIFFERENCES: ${diffs.length}\n${diffs.slice(0, 5).join("\n")}`); process.exit(1); }
console.log("PARITY OK: Rust output is identical to the TypeScript oracle for every case.");
