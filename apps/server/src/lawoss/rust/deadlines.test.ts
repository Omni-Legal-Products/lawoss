import { describe, expect, test } from "bun:test";
import { calculateDeadline, DeadlineInputSchema } from "../../calendar/deadline-rules.js";
import oracleFixtures from "../../calendar/fixtures/deadline-oracles.json" with { type: "json" };
import { beforeAll } from "bun:test";
import { calculateDeadlineRust, loadRustDeadlines, rustDeadlineMode, setShadowReporter, withRustDeadline, type ShadowReport } from "./deadlines.js";

const de = { rule: "de-zpo-period", region: "NW", duration: 1, unit: "months", source: "Synthetic comparison fixture" };
const parsed = (raw: unknown) => DeadlineInputSchema.parse(raw);

beforeAll(loadRustDeadlines);
describe("LAWOSS Rust deadlines (WebAssembly)", () => {
  test("mode comes from LAWOSS_RUST_DEADLINES and defaults to off", () => {
    expect(rustDeadlineMode({})).toBe("off");
    expect(rustDeadlineMode({ LAWOSS_RUST_DEADLINES: "shadow" })).toBe("shadow");
    expect(rustDeadlineMode({ LAWOSS_RUST_DEADLINES: "1" })).toBe("rust");
    expect(rustDeadlineMode({ LAWOSS_RUST_DEADLINES: "yes" })).toBe("off");
  });
  test.each(oracleFixtures.cases)("Rust matches recorded LTO/Gebühren-Portal oracle %#", fixture => {
    const input = parsed({ ...fixture.input, ...de, duration: fixture.input.duration, unit: fixture.input.unit, region: fixture.input.region });
    const rust = calculateDeadlineRust(input);
    if (!("ok" in rust)) throw new Error(JSON.stringify(rust));
    expect(rust.ok.deadlineDay).toBe(fixture.ltoDate);
    expect(rust.ok).toEqual(calculateDeadline(input) as never);
  });
  test("rust mode returns the same receipt and throws the same ApiError", async () => {
    const input = parsed({ ...de, triggerDate: "2026-01-31" });
    expect(await withRustDeadline(input, () => calculateDeadline(input), "rust")).toEqual(calculateDeadline(input));
    const bad = parsed({ ...de, triggerDate: "2036-01-01" });
    let tsError: any, rustError: any;
    try { calculateDeadline(bad); } catch (e) { tsError = e; }
    try { await withRustDeadline(bad, () => calculateDeadline(bad), "rust"); } catch (e) { rustError = e; }
    expect([rustError.status, rustError.code, rustError.message]).toEqual([tsError.status, tsError.code, tsError.message]);
  });
  test("shadow mode keeps TypeScript authoritative and reports mismatches", async () => {
    const reports: ShadowReport[] = []; setShadowReporter(r => reports.push(r));
    const input = parsed({ ...de, triggerDate: "2026-01-31" });
    expect(await withRustDeadline(input, () => calculateDeadline(input), "shadow")).toEqual(calculateDeadline(input));
    expect(reports).toHaveLength(0);
    const tampered = { ...(calculateDeadline(input) as object), deadlineDay: "2026-03-03" };
    expect(await withRustDeadline(input, () => tampered, "shadow")).toBe(tampered);
    expect(reports).toHaveLength(1);
  });
});
