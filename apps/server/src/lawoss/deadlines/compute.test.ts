import { expect, test } from "bun:test";
import { calculate, selectRule } from "./compute.js";
import { fixtureInput, fixtureRule, fixtureHolidays } from "./fixtures.js";

test("synthetic date-only profile skips trigger and weekend/holiday chain and refuses missing coverage", () => {
  const rule = fixtureRule(), holidays = fixtureHolidays(), input = fixtureInput("2026-10-23");
  const result = calculate(input, rule, holidays);
  expect(result.kind).toBe("determinate");
  if (result.kind === "determinate") { expect(result.dueDate).toBe("2026-10-27"); expect(result.timeZone).toBe("Europe/Prague"); }
  expect(calculate(input, rule, { ...holidays, years: [] }).kind).toBe("indeterminate");
  expect(selectRule(input, [rule])).toMatchObject({ code: "unverified_rule" });
  expect(calculate({ ...input, scenario: "correction" }, rule, holidays).kind).toBe("indeterminate");
  expect(calculate({ ...input, statedDuration: 15 }, rule, holidays).kind).toBe("indeterminate");
});

import { proposedRulePacks, proposedHolidaySet } from "./rules.js";
test("independent Oct13 oracle distinguishes Czech Oct28 holiday from Slovak ordinary working day", () => {
  for (const jurisdiction of ["cz","sk"] as const) {
    const rule=proposedRulePacks.find(rule=>rule.jurisdiction===jurisdiction)!;
    const input=fixtureInput("2026-10-13"); input.jurisdiction=jurisdiction;input.ruleId=rule.id;input.ruleVersion=rule.version;input.delivery!.timeZone=jurisdiction==="cz"?"Europe/Prague":"Europe/Bratislava";
    const result=calculate(input,rule,proposedHolidaySet(jurisdiction));
    expect(result.kind).toBe("determinate"); if(result.kind==="determinate")expect(result.dueDate).toBe(jurisdiction==="cz"?"2026-10-29":"2026-10-28");
    expect(selectRule(input,proposedRulePacks)).toMatchObject({code:"unverified_rule"});
  }
});
test("2026 Slovak temporary exceptions and nonworking removals are explicit; year boundary is unavailable", () => {
  const holidays=proposedHolidaySet("sk");
  for(const day of ["2026-05-08","2026-09-15","2026-09-01","2026-10-28","2026-11-17"])expect(holidays.dates).not.toContain(day);
  const rule=fixtureRule(), input=fixtureInput("2026-12-31");
  expect(calculate(input,rule,fixtureHolidays()).kind).toBe("indeterminate");
});
test("2027–2033 proposed profiles: Easter, Slovak 15 September, year crossings and the 2034 boundary", () => {
  const cases: [ "cz" | "sk", string, string | null ][] = [
    ["cz","2027-03-11","2027-03-30"], ["sk","2027-03-11","2027-03-30"],
    ["cz","2027-08-31","2027-09-15"], ["sk","2027-08-31","2027-09-16"],
    ["sk","2027-08-17","2027-09-01"], ["cz","2027-09-13","2027-09-29"],
    ["cz","2027-12-20","2028-01-04"], ["sk","2027-12-20","2028-01-04"],
    ["cz","2028-03-30","2028-04-18"], ["cz","2030-04-04","2030-04-23"], ["sk","2031-08-31","2031-09-16"],
    ["sk","2032-12-22","2033-01-07"], ["cz","2033-03-31","2033-04-19"],
    ["cz","2033-12-20",null], ["sk","2033-12-20",null],
  ];
  for (const [jurisdiction, day, due] of cases) {
    const rule=proposedRulePacks.find(r=>r.jurisdiction===jurisdiction&&r.version==="2027-2033-proposed")!;
    expect(rule.coveredYears).toEqual([2027,2028,2029,2030,2031,2032,2033]); expect(rule.status).toBe("synthetic_only");
    const input=fixtureInput(day); input.jurisdiction=jurisdiction; input.ruleId=rule.id; input.ruleVersion=rule.version; input.delivery!.timeZone=jurisdiction==="cz"?"Europe/Prague":"Europe/Bratislava";
    const result=calculate(input,rule,proposedHolidaySet(jurisdiction,rule.holidaySetId));
    if (due===null) expect(result.kind).toBe("indeterminate"); else { expect(result.kind).toBe("determinate"); if(result.kind==="determinate") expect(result.dueDate).toBe(due); }
    expect(selectRule(input,proposedRulePacks)).toMatchObject({code:"unverified_rule"});
  }
  const sk=proposedHolidaySet("sk","sk-holidays-2027-2033-proposed").dates;
  for (const day of ["2027-05-08","2027-09-15"]) expect(sk).toContain(day);
  for (const day of ["2027-09-01","2027-10-28","2027-11-17"]) expect(sk).not.toContain(day);
});
