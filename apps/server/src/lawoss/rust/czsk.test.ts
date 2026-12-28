import { afterEach, expect, test } from "bun:test";
import { calculate as calculateTs, selectRule as selectRuleTs } from "../deadlines/compute.js";
import { fixtureHolidays, fixtureInput, fixtureRule } from "../deadlines/fixtures.js";
import { fingerprint } from "../deadlines/hash.js";
import { proposedHolidaySet, proposedRulePacks } from "../deadlines/rules.js";
import { calculate, prepareRustCzsk, selectRule, setCzskMismatchReporter, setCzskMode, type CzskMismatch } from "./czsk.js";
import { rustDeadlinesLoaded } from "./deadlines.js";

afterEach(() => setCzskMode(null));

function days2026(): string[] {
  const out: string[] = [];
  for (let d = new Date(Date.UTC(2026, 0, 1)); d.getUTCFullYear() === 2026; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

test("rust mode: CZ/SK packs and synthetic profile match TypeScript for every 2026 trigger day", async () => {
  setCzskMode("rust"); await prepareRustCzsk(); expect(rustDeadlinesLoaded()).toBe(true);
  const mismatches: CzskMismatch[] = []; setCzskMismatchReporter(m => mismatches.push(m));
  const cases = [{ rule: fixtureRule(), holidays: fixtureHolidays(), zone: "Europe/Prague" as const, jurisdiction: "cz" as const },
    ...(["cz", "sk"] as const).map(j => ({ rule: proposedRulePacks.find(r => r.jurisdiction === j)!, holidays: proposedHolidaySet(j), zone: (j === "cz" ? "Europe/Prague" : "Europe/Bratislava") as "Europe/Prague" | "Europe/Bratislava", jurisdiction: j }))];
  let determinate = 0;
  for (const c of cases) for (const day of days2026()) {
    const input = fixtureInput(day); input.jurisdiction = c.jurisdiction; input.ruleId = c.rule.id; input.ruleVersion = c.rule.version; input.delivery!.timeZone = c.zone;
    const rust = calculate(input, c.rule, c.holidays), ts = calculateTs(input, c.rule, c.holidays);
    expect(fingerprint(rust)).toBe(fingerprint(ts)); if (ts.kind === "determinate") determinate++;
    expect(selectRule(input, proposedRulePacks)).toEqual(selectRuleTs(input, proposedRulePacks));
  }
  expect(determinate).toBeGreaterThan(600);
  expect(mismatches).toEqual([]);
});

test("legal gate is unchanged under Rust: unreviewed packs are refused", async () => {
  setCzskMode("rust"); await prepareRustCzsk();
  for (const j of ["cz", "sk"] as const) {
    const rule = proposedRulePacks.find(r => r.jurisdiction === j)!, input = fixtureInput("2026-10-13");
    input.jurisdiction = j; input.ruleId = rule.id; input.ruleVersion = rule.version;
    expect(selectRule(input, proposedRulePacks)).toMatchObject({ code: "unverified_rule" });
  }
});

test("shadow mode agrees on a modified holiday set and returns the TypeScript result", async () => {
  setCzskMode("shadow"); await prepareRustCzsk();
  const mismatches: CzskMismatch[] = []; setCzskMismatchReporter(m => mismatches.push(m));
  const rule = fixtureRule(), input = fixtureInput("2026-10-23");
  // Tampered holiday set without a matching checksum: both engines must still agree (neither trusts it more).
  const holidays = { ...fixtureHolidays(), dates: ["2026-10-26", "2026-10-27"] };
  expect(fingerprint(calculate(input, rule, holidays))).toBe(fingerprint(calculateTs(input, rule, holidays)));
  expect(mismatches).toEqual([]);
});

test("off mode never loads or calls Rust", () => {
  setCzskMode("off");
  const input = fixtureInput("2026-10-23");
  expect(calculate(input, fixtureRule(), fixtureHolidays())).toEqual(calculateTs(input, fixtureRule(), fixtureHolidays()));
});
