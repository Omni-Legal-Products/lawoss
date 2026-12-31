import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { ApiError } from "../../errors.js";
import { calculateDeadline, DeadlineInputSchema } from "../../calendar/deadline-rules.js";
import oracleFixtures from "../../calendar/fixtures/deadline-oracles.json" with { type: "json" };
import { calculateDeadlineRust, loadRustDeadlines, rustDeadlineMode, setShadowReporter, withRustDeadline, type ShadowReport } from "./deadlines.js";

const de = { rule: "de-zpo-period", region: "NW", duration: 1, unit: "months", source: "Synthetic comparison fixture" };
const parsed = (raw: unknown) => DeadlineInputSchema.parse(raw);

describe("LAWOSS Rust deadlines (WebAssembly)", () => {
  beforeAll(loadRustDeadlines);
  afterEach(() => setShadowReporter());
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
    expect(rust.ok).toEqual(calculateDeadline(input));
  });
  test("rust mode returns the same receipt and throws the same ApiError", async () => {
    const input = parsed({ ...de, triggerDate: "2026-01-31" });
    expect(await withRustDeadline(input, () => calculateDeadline(input), "rust")).toEqual(calculateDeadline(input));
    const bad = parsed({ ...de, triggerDate: "2036-01-01" });
    let tsError: unknown, rustError: unknown;
    try { calculateDeadline(bad); } catch (e) { tsError = e; }
    try { await withRustDeadline(bad, () => calculateDeadline(bad), "rust"); } catch (e) { rustError = e; }
    if (!(tsError instanceof ApiError) || !(rustError instanceof ApiError)) throw new Error("Both engines must reject an out-of-range date");
    expect([rustError.status, rustError.code, rustError.message]).toEqual([tsError.status, tsError.code, tsError.message]);
  });
  test("shadow mode keeps TypeScript authoritative and reports mismatches", async () => {
    const reports: ShadowReport[] = []; setShadowReporter(r => reports.push(r));
    const input = parsed({ ...de, triggerDate: "2026-01-31" });
    expect(await withRustDeadline(input, () => calculateDeadline(input), "shadow")).toEqual(calculateDeadline(input));
    expect(reports).toHaveLength(0);
    const tampered = { ...calculateDeadline(input), deadlineDay: "2026-03-03" };
    expect(await withRustDeadline(input, () => tampered, "shadow")).toBe(tampered);
    expect(reports).toHaveLength(1);
  });
});

test("calendar and CZ/SK share one cold start, preserve shadow results on failure, and retry", () => {
  // Isolate both the module cache and the failing compiler from other server tests.
  execFileSync(process.execPath, ["-e", `
    import assert from "node:assert/strict";
    import { withRustDeadline, rustDeadlinesLoaded, setShadowReporter } from "./deadlines.ts";
    import { calculate, prepareRustCzsk, setCzskMode, setCzskMismatchReporter } from "./czsk.ts";
    import { calculate as calculateTs } from "../deadlines/compute.ts";
    import { fixtureRule, fixtureInput, fixtureHolidays } from "../deadlines/fixtures.ts";

    const compile = WebAssembly.compile;
    const failure = new Error("synthetic WASM startup failure");
    let attempts = 0;
    WebAssembly.compile = async bytes => {
      if (++attempts === 1) throw failure;
      return compile(bytes);
    };
    const reports = [];
    setShadowReporter(r => reports.push(r.rust));
    setCzskMismatchReporter(r => reports.push(r.fn));
    setCzskMode("off");
    await prepareRustCzsk();
    assert.equal(await withRustDeadline({}, () => 1, "off"), 1);
    assert.equal(attempts, 0);

    const refusal = new Error("original TypeScript refusal");
    const result = { deadlineDay: "2026-01-31" };
    setCzskMode("shadow");
    const [value] = await Promise.all([
      withRustDeadline({}, () => result, "shadow"),
      assert.rejects(withRustDeadline({}, () => { throw refusal; }, "shadow"), e => e === refusal),
      prepareRustCzsk(),
      assert.rejects(withRustDeadline({}, () => result, "rust"), e => e === failure),
    ]);
    assert.equal(value, result);
    assert.equal(attempts, 1);
    assert.equal(rustDeadlinesLoaded(), false);
    assert.equal(reports.filter(r => r.kind === "crash").length, 2);
    assert.ok(reports.includes("load"));
    const args = [fixtureInput(), fixtureRule(), fixtureHolidays()];
    assert.deepEqual(calculate(...args), calculateTs(...args));

    setCzskMode("rust");
    await Promise.all([prepareRustCzsk(), prepareRustCzsk()]);
    assert.equal(attempts, 2);
    assert.equal(rustDeadlinesLoaded(), true);
    assert.deepEqual(calculate(...args), calculateTs(...args));
  `], { cwd: import.meta.dir, timeout: 4000 });
});
