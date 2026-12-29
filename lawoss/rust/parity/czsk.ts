/**
 * WP 1.2 parity: apps/server/src/lawoss/deadlines/compute.ts (oracle) vs lawoss-deadlines-czsk.
 * Run from the repo root: bun lawoss/rust/parity/czsk.ts <czsk-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { calculate, selectRule } from "../../../apps/server/src/lawoss/deadlines/compute.ts";
import { fingerprint, stableJson } from "../../../apps/server/src/lawoss/deadlines/hash.ts";
import { fixtureHolidays, fixtureInput, fixtureRule } from "../../../apps/server/src/lawoss/deadlines/fixtures.ts";
import { proposedHolidaySet, proposedRulePacks } from "../../../apps/server/src/lawoss/deadlines/rules.ts";

const [bin, countArg] = process.argv.slice(2), total = Number(countArg ?? 20000);
let seed = 0x5eed; const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const day = (base: string, n: number) => { const d = new Date(`${base}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const approved = (r: any) => ({ ...r, status: "approved", reviewedBy: ["Synthetic reviewer"], reviewedAt: "2026-12-01T00:00:00Z" });
const synthetic = fixtureRule(), synthHol = fixtureHolidays();
const profiles = [
  { rule: synthetic, holidays: synthHol },
  { rule: approved(synthetic), holidays: synthHol },
  ...proposedRulePacks.map(r => ({ rule: r, holidays: proposedHolidaySet(r.jurisdiction, r.holidaySetId) })),
  ...proposedRulePacks.map(r => ({ rule: { ...r, excludeTriggerDay: false, finalDayAdjustment: "none" }, holidays: proposedHolidaySet(r.jurisdiction, r.holidaySetId) })),
];
const cases: any[] = [];
for (let i = 0; i < total; i++) {
  const p = pick(profiles), d = day("2025-12-20", Math.floor(rnd() * 390)), input: any = fixtureInput(d);
  input.jurisdiction = rnd() < 0.95 ? p.rule.jurisdiction : pick(["cz", "sk"]);
  input.ruleId = rnd() < 0.97 ? p.rule.id : "other"; input.ruleVersion = rnd() < 0.97 ? p.rule.version : "x";
  const zone = input.jurisdiction === "cz" ? "Europe/Prague" : "Europe/Bratislava";
  input.delivery.timeZone = rnd() < 0.95 ? zone : pick(["Europe/Prague", "Europe/Bratislava"]);
  input.delivery.occurredAt = pick([`${d}T12:00:00+02:00`, `${d}T00:30:00+01:00`, `${d}T23:30:00Z`, `${d}T22:59:59.123Z`, `${day(d, -1)}T23:30:00Z`, `${d}T08:15+01:00`]);
  if (rnd() < 0.05) input.ruleEffectiveOn = day(d, 1);
  if (rnd() < 0.05) input.delivery.evidence = { ...input.delivery.evidence, completeness: pick(["partial", "failed"]) };
  if (rnd() < 0.05) input.evidence = [{ ...input.evidence[0], completeness: "partial" }];
  if (rnd() < 0.1) input.statedDuration = pick([1, 15, 30]);
  if (rnd() < 0.1) input.scenario = pick(["ordinary_actual_service", "deemed_service", "correction", "wrong_advice", "other"]);
  if (rnd() < 0.03) input.uncertainties = [{ code: "stale_source", evidenceIds: [], detail: "x", blocking: true }];
  if (rnd() < 0.03) input.delivery = null;
  const holidays = rnd() < 0.03 ? { ...p.holidays, hash: "f".repeat(64) } : p.holidays;
  cases.push({ input, rule: p.rule, holidays, catalogue: rnd() < 0.5 ? [approved(synthetic), synthetic, ...proposedRulePacks] : [synthetic, approved(synthetic), ...proposedRulePacks] });
}
// Collation probes: random identifier-like keys.
const alphabet = "abcABC019_-xyzXYZ";
for (let i = 0; i < 3000; i++) {
  const keys: Record<string, number> = {};
  for (let k = 0; k < 6; k++) { let s = ""; const n = 1 + Math.floor(rnd() * 6); for (let j = 0; j < n; j++) s += pick([...alphabet]); keys[s] = k; }
  cases.push({ input: {}, rule: {}, holidays: {}, keys });
}
const run = spawnSync(bin, { input: cases.map(c => JSON.stringify(c)).join("\n"), maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(String(run.stderr));
const rust = run.stdout.toString().trim().split("\n").map(l => JSON.parse(l));
const sorted = (v: any): any => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
let diffs = 0, determinate = 0, gated = 0, collation = 0; const shown: string[] = [];
cases.forEach((c, i) => {
  const r = rust[i];
  if (c.keys) { collation++; const ts = stableJson(c.keys); if (ts !== r.stable) { diffs++; if (shown.length < 8) shown.push(`collation ${ts} vs ${r.stable}`); } return; }
  const calc = calculate(c.input, c.rule, c.holidays), sel: any = selectRule(c.input, c.catalogue);
  if (calc.kind === "determinate") determinate++;
  if ("code" in sel) gated++;
  const ok = JSON.stringify(sorted(calc)) === JSON.stringify(sorted(r.calculation)) && fingerprint(calc) === r.calculationFingerprint
    && JSON.stringify(sorted("code" in sel ? sel : { id: sel.id })) === JSON.stringify(sorted(r.selected));
  if (!ok) { diffs++; if (shown.length < 8) shown.push(`#${i}\n ts:   ${JSON.stringify(calc)} ${fingerprint(calc)}\n rust: ${JSON.stringify(r.calculation)} ${r.calculationFingerprint}`); }
});
console.log(`cases=${cases.length - collation} determinate=${determinate} gated(unverified_rule)=${gated} collation-probes=${collation} differences=${diffs}`);
if (diffs) { console.log(shown.join("\n")); process.exit(1); }
console.log("PARITY OK: CZ/SK calculations, fingerprints, rule gate and key collation identical to TypeScript.");
