import assert from "node:assert/strict";
import test from "node:test";
import { cleanExit, parseFootprints, treeSample, parseProcessTable, planClientVisits, parseSmapsRollup, parseTopMemory, parseTopOutput, processKind, selectTree, summarize } from "./memory.mjs";

test("strom procesov: potomkovia aj osirelé procesy s cestou appky", () => {
  const rows = parseProcessTable([
    "  10     1 /Applications/LAWOSS.app/Contents/MacOS/LAWOSS",
    "  11    10 /Applications/LAWOSS.app/Contents/Frameworks/LAWOSS Helper --type=gpu-process",
    "  12    10 /Applications/LAWOSS.app/Contents/Resources/sidecars/opencode-aarch64-apple-darwin serve --port 1",
    "  13    12 /Applications/LAWOSS.app/Contents/Resources/node/node /tmp/p/run.mjs mcp",
    "  20     1 /Applications/LAWOSS.app/Contents/Resources/node/node /tmp/p/run.mjs mcp",
    "  30     1 /usr/bin/unrelated",
  ].join("\n"));
  assert.deepEqual(selectTree(rows, 10, ["/Applications/LAWOSS.app"]).map((row) => row.pid), [10, 11, 12, 13, 20]);
  assert.deepEqual(selectTree(rows, 10).map((row) => row.pid), [10, 11, 12, 13]);
});

test("macOS top MEM a Linux PSS", () => {
  assert.equal(parseTopMemory("512K"), 0.5);
  assert.equal(parseTopMemory("80M+"), 80);
  assert.equal(parseTopMemory("1.5G"), 1536);
  assert.equal(parseTopMemory("bad"), 0);
  assert.deepEqual([...parseTopOutput("Processes: 3 total\nPID   MEM\n10    250M\n12    1.2G-\n").entries()], [[10, 250], [12, 1228.8]]);
  assert.equal(parseSmapsRollup("Rss:  204800 kB\nPss:   102400 kB\n"), 100);
});

test("druh procesu", () => {
  assert.equal(processKind("/x/rust/lawoss-server --desktop-stdio"), "rust");
  assert.equal(processKind("/x/LAWOSS Helper (Renderer) --type=renderer"), "renderer");
  assert.equal(processKind("/x/sidecars/opencode-aarch64-apple-darwin serve --port 5"), "engine");
  assert.equal(processKind("/x/node/node /p/scripts/run.mjs mcp"), "mcp");
  assert.equal(processKind("/bin/sh -c read lawoss-engine-watchdog 12 5"), "watchdog");
  assert.equal(processKind("/x/LAWOSS.app/Contents/MacOS/LAWOSS"), "main");
});

test("súhrn: špička rozhoduje o rozpočte", () => {
  const samples = [100, 1500, 2100, 1600].map((totalMb, index) => ({ t: index * 2, phase: "open", rootPresent: true, missing: 0, processes: 7 + index, totalMb, byKind: { main: totalMb } }));
  const result = summarize(samples, 2048);
  assert.equal(result.peakMb, 2100);
  assert.equal(result.peakBytes, 2100 * 1024 * 1024);
  assert.equal(result.peakAtSeconds, 4);
  assert.equal(result.withinBudget, false);
  assert.equal(result.maxProcesses, 10);
  assert.equal(summarize(samples.slice(0, 2), 2048).withinBudget, true);
});

test("no samples cannot certify the RAM budget", () => {
  assert.equal(summarize([], 2048).withinBudget, false);
  assert.equal(summarize([{ totalMb: 0, processes: 0 }], 2048).withinBudget, false);
});

test("the configured scenario requires distinct registered clients and a return visit", () => {
  const workspaces = [{ id: "home", path: "other" }, { id: "B", path: "b" }, { id: "A", path: "a" }];
  assert.deepEqual(planClientVisits(workspaces, ["a", "b"], 2, 2), ["B", "A", "B"]);
  assert.deepEqual(planClientVisits(workspaces, ["a", "b"], 2, 1), ["B", "B"]);
  assert.throws(() => planClientVisits([], ["a", "b"], 2, 2));
  assert.throws(() => planClientVisits(workspaces, ["a", "b"], 2, 3));
  assert.throws(() => planClientVisits(workspaces, ["a"], 2, 1));
  assert.throws(() => planClientVisits(workspaces, ["a", "b"], 2, 0));
  assert.throws(() => planClientVisits([...workspaces, { id: "X", path: "b" }], ["a", "b"], 2, 1));
  assert.throws(() => planClientVisits([{ id: "B", path: "a" }, workspaces[1]], ["a", "b"], 2, 1));
});

test("a synthetic registration needs a non-empty ID unique across all workspaces", () => {
  for (const id of ["", " ", null, 3]) {
    assert.throws(() => planClientVisits([{ path: "a", id }], ["a"], 1, 1));
  }
  const workspaces = [{ id: "A", path: "a" }, { id: "A", path: "home" }];
  assert.throws(() => planClientVisits(workspaces, ["a"], 1, 1));
});

test("the budget requires a live root, valid totals and coverage of every requested phase", () => {
  const { rows, footprints } = parseFootprints("10\t1\t10485760\tLAWOSS\n12\t10\t4194304\tnode layout-worker.cjs\n");
  const ready = treeSample(rows, footprints, 10, "ready", 0);
  const open = treeSample(rows, footprints, 10, "open", 0.125);
  assert.deepEqual(ready.byKind, { main: 10, layout: 4 });
  const result = summarize([ready, open], 14, ["ready", "open"]);
  assert.equal(result.withinBudget, true);
  assert.equal(result.maxGapSeconds, 0.125);
  assert.equal(summarize([], 2048).withinBudget, false);
  assert.equal(summarize([], 2048).peakMb, null);
  for (const budget of [0, -1, NaN, Infinity, 13.99]) assert.equal(summarize([open], budget).withinBudget, false);
  for (const totalMb of [0, -1, NaN, Infinity]) assert.equal(summarize([{ ...ready, totalMb }], 2048).withinBudget, false);
  const absent = treeSample(rows.slice(1), footprints, 10, "open", 2);
  assert.equal(summarize([absent], 2048).withinBudget, false);
  const partial = treeSample(rows, new Map([[10, 5]]), 10, "open", 1);
  const missing = summarize([ready, absent, partial], 2048, ["ready", "open"]);
  assert.equal(missing.withinBudget, false);
  assert.deepEqual(missing.missingPhases, ["open"]);
  assert.equal(missing.incompleteSamples, 2);
  const over = treeSample(rows, new Map([[10, 2048.01]]), 10, "open", 2);
  assert.equal(summarize([ready, open, over], 2048).withinBudget, false);
  assert.equal(summarize([ready, open, over], 2048).peakMb, 2049);
});

test("malformed or missing native measurements never become zero-cost children", () => {
  for (const data of ["", "broken", "1\t2\tbad\tmain", "1\t2\t128\tmain\n1\t2\t128\tmain"]) {
    assert.throws(() => parseFootprints(data));
  }
  const { rows, footprints } = parseFootprints("1\t0\t1234\tmain\n2\t1\t0\tnode\n");
  assert.equal(treeSample(rows, footprints, 1, "settle", 1).missing, 1);
});

test("macOS sampler reports a live parent and child on successive requests", { skip: process.platform !== "darwin" }, async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "footprint-test-"));
  const file = join(root, "footprint");
  try {
    execFileSync("xcrun", ["clang", "-O2", "-Wall", "-Wextra", "-Werror", join(import.meta.dirname, "footprint.c"), "-o", file], { timeout: 60_000 });
    const output = execFileSync(file, [String(process.pid)], { input: "??", encoding: "utf8", timeout: 10_000 });
    const frames = output.trimEnd().split("\n\n");
    assert.equal(frames.length, 2);
    for (const frame of frames) {
      const { rows, footprints } = parseFootprints(frame);
      assert.ok(footprints.get(process.pid) > 0);
      assert.ok(rows.some(row => row.ppid === process.pid && footprints.get(row.pid) > 0));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("forced shutdown, crashes and leftover processes cannot certify a memory run", () => {
  const clean = { rootExited: true, exitCode: 0, signal: null, forcedCleanupLogged: false };
  assert.equal(cleanExit(clean, 0), true);
  assert.equal(cleanExit(clean, 1), false);
  assert.equal(cleanExit({ ...clean, forcedCleanupLogged: true }, 0), false);
  assert.equal(cleanExit({ ...clean, exitCode: 1 }, 0), false);
  assert.equal(cleanExit({ ...clean, signal: "SIGKILL", exitCode: null }, 0), false);
  assert.equal(cleanExit({ ...clean, rootExited: false }, 0), false);
});
