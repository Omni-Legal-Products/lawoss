import assert from "node:assert/strict";
import test from "node:test";
import { readWindowsFrame } from "./windows.mjs";
import { windowsCoverage, cleanExit, parseFootprints, treeSample, parseProcessTable, planClientVisits, parseSmapsRollup, parseTopMemory, parseTopOutput, processKind, selectTree, summarize } from "./memory.mjs";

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

test("Windows frame rejects a failed snapshot without consuming the next exit response", async () => {
  const row = "1234\t123\t8192\tlawoss.exe";
  const replies = [row, "", row, "!table-offset\t13\t1000\t128", "", "running", ""];
  const line = async () => replies.shift();
  assert.deepEqual(await readWindowsFrame(line), { rows: [row], unlisted: 0 });
  await assert.rejects(readWindowsFrame(line), {
    message: "Windows sampler table-offset failed (code 13, observed 1000, expected 128)",
  });
  assert.equal(await line(), "running");
  assert.deepEqual(await readWindowsFrame(line), { rows: [], unlisted: 0 });
  assert.equal(replies.length, 0);
});

test("Windows sampler reports only known numeric diagnostics and bounds each frame", async () => {
  for (const diagnostic of ["!job-before\t13\t1\t2", "!process-table\t3221225476\t0\t67108864"]) {
    const replies = [diagnostic, ""];
    await assert.rejects(readWindowsFrame(async () => replies.shift()), /Windows sampler (job-before|process-table) failed/);
    assert.equal(replies.length, 0);
  }
  for (const diagnostic of ["!job-after\t13\tsecret\t2", "!unexpected\t0\t1\t2"]) {
    const replies = [diagnostic, ""];
    await assert.rejects(readWindowsFrame(async () => replies.shift()), { message: "Invalid Windows sampler error frame" });
  }
  await assert.rejects(readWindowsFrame(async () => "1\t2\t3\tapp"), /Oversized process table/);
});

test("Windows keeps every measured member when a job loses a PID during enumeration", async () => {
  const members = Array.from({ length: 21 }, (_, i) => `${100 + i}\t1\t1048576\tapp`);
  for (const footer of ["~job\t21\t21\t20\t21", "~job\t20\t21\t21\t21", "~job\t20\t21\t20\t21"]) {
    const replies = [...members, footer, "", "running"];
    const { rows, unlisted } = await readWindowsFrame(async () => replies.shift());
    assert.deepEqual(rows, members);
    assert.equal(replies.shift(), "running");
    const tree = parseFootprints(rows.join("\n"));
    const partial = treeSample(tree.rows, tree.footprints, 100, "open", 1, unlisted);
    assert.equal(partial.totalMb, 21);
    assert.equal(partial.missing, 1);
    assert.equal(partial.unlisted, 1);
    const valid = Array.from({ length: 100 }, (_, i) => treeSample(tree.rows, tree.footprints, 100, "open", i));
    assert.equal(windowsCoverage(valid.with(1, partial)), false, "a partial peak cannot certify a run");
    valid[2].totalMb++;
    assert.equal(windowsCoverage(valid.with(1, partial)), true);
    assert.equal(windowsCoverage(valid.with(-1, partial)), false);
    assert.equal(summarize(valid.with(1, partial), 20).incompleteSamples, 1);
    tree.footprints.set(101, 0);
    assert.equal(treeSample(tree.rows, tree.footprints, 100, "open", 1, unlisted).missing, 2);
  }
});

test("Windows refuses unverified shutdown, malformed or oversized membership and real query failures", async () => {
  const row = "100\t1\t1048576\tapp", footer = "~job\t1\t1\t1\t2";
  for (const input of [
    [footer], [row, footer, footer], [row, footer, row], [row, "~job\t1\t1\t1\t1"],
    [row, "~job\t1\t1\t0\t1"], [row, "~job\t2\t1\t1\t2"], [row, "~job\t1\t1\t1\t4097"],
    [row, "~job\t1\t1\t2\t3"], [row, "~job\t1\t1\t1\tsecret"], ["!job-after\t234\t0\t4096"],
  ]) {
    const replies = [...input, ""];
    await assert.rejects(readWindowsFrame(async () => replies.shift()), /Windows sampler/);
  }
  const replies = [row, footer, "", "running"];
  await assert.rejects(readWindowsFrame(async () => replies.shift(), true), /Windows sampler/);
  assert.equal(replies.shift(), "running");
});

test("Windows requires complete endpoints, a complete peak and at least 99% complete samples", () => {
  const valid = Array.from({ length: 100 }, (_, i) => ({
    t: i / 10, phase: "open", rootPresent: true, missing: 0, processes: 2, totalMb: 512,
  }));
  const partial = { ...valid[1], missing: 1, totalMb: 400 };
  const middle = valid.with(1, partial);
  assert.equal(windowsCoverage([]), false);
  assert.equal(windowsCoverage(valid), true);
  assert.equal(windowsCoverage(middle), true);
  assert.equal(windowsCoverage(valid.with(0, partial)), false);
  assert.equal(windowsCoverage(valid.with(-1, partial)), false);
  assert.equal(windowsCoverage(middle.with(2, partial)), false);
  assert.equal(windowsCoverage(valid.with(1, { ...partial, rootPresent: false })), false);
  for (const totalMb of [512, 600, 2049]) {
    const incompletePeak = valid.with(1, { ...partial, totalMb });
    assert.equal(windowsCoverage(incompletePeak), false);
    assert.equal(summarize(incompletePeak, 2048).peakMb, totalMb);
  }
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

test("Windows role markers classify packaged components independently from the total", () => {
  const { rows, footprints } = parseFootprints([
    "100\t1\t10485760\tapp",
    "104\t100\t1048576\tapp --type=renderer",
    "108\t100\t2097152\topencode.exe serve",
    "112\t108\t3145728\tnode.exe run.mjs",
    "116\t100\t4194304\tnode.exe layout-worker.cjs",
    "120\t100\t5242880\tnode.exe native-worker.cjs",
  ].join("\r\n"));
  const sample = treeSample(rows, footprints, 100, "open", 1);
  assert.deepEqual(sample.byKind, { main: 10, renderer: 1, engine: 2, mcp: 3, layout: 4, ocr: 5 });
  assert.equal(sample.totalMb, 25);
});

test("Windows job captures detached grandchildren after parent exit and reaps them on EOF", {
  skip: process.platform !== "win32" || !process.env.VCToolsInstallDir,
  timeout: 90_000,
}, async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createInterface } = await import("node:readline");
  const { setTimeout: delay } = await import("node:timers/promises");
  const { buildWindowsSampler } = await import("./memory.mjs");
  const root = mkdtempSync(join(tmpdir(), "footprint test "));
  let helper;
  try {
    writeFileSync(join(root, "layout-worker.cjs"), `
      global.fixture = Buffer.alloc(20 * 1024 * 1024, 42);
      const fs = require("node:fs");
      fs.writeFileSync("pid.tmp", String(process.pid));
      fs.renameSync("pid.tmp", "ready");
      setTimeout(() => process.exit(1), 30000);
    `);
    writeFileSync(join(root, "parent.cjs"), `
      const worker = require("node:child_process").spawn(process.execPath, ["layout-worker.cjs", "private-argument"], {
        detached: true, stdio: "ignore", windowsHide: true,
      });
      worker.unref();
    `);
    const main = join(root, "main.cjs");
    writeFileSync(main, `
      delete process.env.NODE_OPTIONS;
      require("node:child_process").execFileSync(process.execPath, ["parent.cjs"], { timeout: 10000 });
      const fs = require("node:fs");
      let reported = false;
      setInterval(() => {
        if (fs.existsSync("quit")) process.exit(0);
        if (!reported && fs.existsSync("ready")) {
          process.stderr.write(fs.readFileSync("ready", "utf8") + "\\n");
          reported = true;
        }
      }, 20);
    `);
    helper = spawn(buildWindowsSampler(root), [process.execPath], {
      cwd: root, windowsHide: true, timeout: 30_000,
      env: { ...process.env, NODE_OPTIONS: '--require="' + main.replaceAll("\\", "/") + '"' },
    });
    const closed = once(helper, "close");
    const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
    const errors = createInterface({ input: helper.stderr })[Symbol.asyncIterator]();
    const line = async () => {
      const row = await lines.next();
      assert.equal(row.done, false);
      return row.value;
    };
    const pid = Number(await line());
    const worker = Number((await errors.next()).value);
    assert.ok(pid > 0 && worker > 0);
    const snapshot = async () => {
      helper.stdin.write("?");
      const { rows: frame } = await readWindowsFrame(line);
      assert.ok(!frame.some(row => row.includes("private-argument")));
      return parseFootprints(frame.join("\n"));
    };
    helper.stdin.write("e");
    assert.equal(await line(), "running");
    const { rows, footprints } = await snapshot();
    // A native console host can be another valid member of the test job.
    assert.ok(!footprints.has(process.pid) && !footprints.has(helper.pid));
    assert.ok(footprints.get(pid) > 0 && footprints.get(worker) >= 16);
    assert.equal(processKind(rows.find(row => row.pid === worker).command), "layout");
    writeFileSync(join(root, "quit"), "");
    let status;
    for (let i = 0; i < 100; i++) {
      helper.stdin.write("e");
      status = await line();
      if (status !== "running") break;
      await delay(50);
    }
    assert.equal(status, "0");
    const survivors = await snapshot();
    assert.ok(!survivors.footprints.has(pid) && survivors.footprints.get(worker) > 0);
    helper.stdin.end();
    assert.deepEqual(await closed, [0, null]);
    for (let i = 0; i < 100; i++) {
      try { process.kill(worker, 0); } catch (error) {
        assert.equal(error.code, "ESRCH");
        return;
      }
      await delay(50);
    }
    assert.fail("Detached worker survived job cleanup");
  } finally {
    helper?.kill();
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});

test("workbook control checks the actual app PID and directory, including Windows aliases", async t => {
  const { mkdtemp, mkdir, rm, symlink, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { verifyDesktopProfile } = await import("./workbook.mjs");
  const root = await mkdtemp(join(tmpdir(), "workbook-profile-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const profile = join(root, "profile"), alias = join(root, "alias"), other = join(root, "other");
  await mkdir(profile);
  await mkdir(other);
  await symlink(profile, alias, process.platform === "win32" ? "junction" : "dir");
  const owner = { pid: process.pid, userData: profile };
  await verifyDesktopProfile(owner, process.pid, alias);
  await assert.rejects(verifyDesktopProfile(owner, process.pid + 1, profile), /Wrong desktop PID/);
  await assert.rejects(verifyDesktopProfile(owner, process.pid, other), /Wrong desktop profile/);
  await writeFile(join(root, "file"), "not a directory");
  await assert.rejects(verifyDesktopProfile({ ...owner, userData: join(root, "file") }, process.pid, join(root, "file")), /Wrong desktop profile/);
});

test("Marketplace reads yield to the sampler, stay serial and drain on shutdown", { timeout: 5000 }, async () => {
  const { marketplaceGit } = await import("./marketplace.mjs");
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let executing = 0, peak = 0;
  const git = marketplaceGit("fixture", async (file, args, options) => {
    assert.equal(file, "git");
    assert.deepEqual(args.slice(0, 2), ["-C", "fixture"]);
    assert.ok(options.timeout > 0 && options.maxBuffer > 0);
    peak = Math.max(peak, ++executing);
    try {
      if (args.at(-1) === "missing") {
        started.resolve();
        await release.promise;
        throw new Error("Missing file");
      }
      return { stdout: Buffer.from([0, 255]) };
    } finally { executing--; }
  });
  const first = assert.rejects(git.read("show", "missing"), /Missing file/);
  const next = git.read("show", "present");
  await started.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executing, 1);
  release.resolve();
  await first;
  assert.deepEqual(await next, Buffer.from([0, 255]));
  assert.equal(peak, 1);
  await git.close();
  await assert.rejects(git.read("show", "late"), /closed/);
});

test("Marketplace shutdown cancels owned Git and refuses more than six reads", { timeout: 5000 }, async () => {
  const { marketplaceGit } = await import("./marketplace.mjs");
  const started = Promise.withResolvers();
  let calls = 0;
  const git = marketplaceGit("fixture", (_, __, { signal }) => new Promise((resolve, reject) => {
    calls++;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    started.resolve();
  }));
  const pending = Array.from({ length: 6 }, () => assert.rejects(git.read("show", "file"), /closed/));
  await started.promise;
  await assert.rejects(git.read("show", "overflow"), /queue/);
  await git.close();
  await Promise.all(pending);
  assert.equal(calls, 1);
});
