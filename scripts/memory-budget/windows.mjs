// The sampler creates the app suspended, assigns it to a private Windows job,
// then releases it. A launcher exiting early cannot hide its descendants.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { buildWindowsSampler, parseFootprints } from "./memory.mjs";

const failure = /^!(job-before|job-after|process-table|table-length|member-limit|private-size|table-offset)\t(\d{1,10})\t(\d{1,10})\t(\d{1,10})$/;

const partial = /^~job\t(\d{1,4})\t(\d{1,4})\t(\d{1,4})\t(\d{1,4})$/;

// Drain the entire response, even if an error follows valid process rows.
// Otherwise a leftover terminator can be mistaken for the next exit status.
export async function readWindowsFrame(line, terminal = false) {
  const rows = [];
  for (;;) {
    const row = await line();
    if (!row) break;
    if (row.startsWith("!")) {
      const match = failure.exec(row);
      if (await line() || !match) throw new Error("Invalid Windows sampler error frame");
      const [, stage, code, actual, limit] = match;
      throw new Error(`Windows sampler ${stage} failed (code ${code}, observed ${actual}, expected ${limit})`);
    }
    if (row.startsWith("~")) {
      const match = partial.exec(row);
      if (await line() || !match || terminal) throw new Error("Invalid or terminal Windows sampler partial frame");
      const [before, assignedBefore, after, assignedAfter] = match.slice(1).map(Number);
      // The same missing PID may affect both queries. Preserve the larger
      // deficit separately from actual PIDs missing in the system table.
      const unlisted = Math.max(assignedBefore - before, assignedAfter - after);
      if (!before || (!after && assignedAfter) || before > assignedBefore || after > assignedAfter || !unlisted ||
          rows.length < Math.max(before, after) || rows.length > before + after || rows.length + unlisted > 4096) {
        throw new Error("Invalid Windows sampler membership counts");
      }
      return { rows, unlisted };
    }
    if (rows.length >= 4096) throw new Error("Oversized process table");
    rows.push(row);
  }
  return { rows, unlisted: 0 };
}

export async function launchWindows(root, executable, env, onOutput) {
  const helper = spawn(buildWindowsSampler(root), [executable], { env, windowsHide: true });
  const closed = once(helper, "close");
  closed.catch(() => {}); // Awaited on shutdown, including early startup failure.
  helper.stderr.on("data", onOutput);
  helper.stdin.on("error", () => { helper.kill(); });
  const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  async function line() {
    const { done, value } = await lines.next();
    if (done) throw new Error(`Windows sampler disconnected (exit ${helper.exitCode}, signal ${helper.signalCode})`);
    return value;
  }
  async function bounded(operation) {
    let expired = false;
    const deadline = setTimeout(() => { expired = true; helper.kill(); }, 10_000);
    try { return await operation(); }
    catch (error) {
      if (expired) throw new Error("Windows sampler watchdog expired", { cause: error });
      throw error;
    }
    finally { clearTimeout(deadline); }
  }
  async function close() {
    helper.stdin.end();
    const [code] = await bounded(() => closed);
    if (code !== 0) throw new Error(`Windows sampler failed (exit ${code})`);
  }
  let pid;
  try {
    pid = Number(await bounded(line));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid packaged application PID");
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }

  const app = { pid, exitCode: null, signalCode: null };
  async function readExit() {
    helper.stdin.write("e");
    const status = await line();
    if (status === "running") return;
    if (!/^\d+$/.test(status)) throw new Error("Invalid Windows process exit status");
    app.exitCode = Number(status);
  }
  async function readTree(terminal = false) {
    return bounded(async () => {
      helper.stdin.write("?");
      const { rows, unlisted } = await readWindowsFrame(line, terminal);
      if (!rows.length && terminal) return { rows: [], footprints: new Map() };
      if (!rows.length) {
        await readExit();
        throw new Error("Application exited before measurement completed");
      }
      const result = parseFootprints(rows.join("\n"));
      if (!terminal && !result.footprints.has(pid)) await readExit();
      return { ...result, unlisted };
    });
  }
  async function shutdown() {
    try {
      // Check for a premature exit before requesting ordinary window close.
      await bounded(readExit);
      if (app.exitCode !== null) throw new Error("Application exited before shutdown");
      helper.stdin.write("q");
      for (let i = 0; i < 150 && app.exitCode === null; i++) {
        await delay(200);
        await bounded(readExit);
      }
      await delay(5000);
      // Count survivors before closing the job and cleaning up its processes.
      return (await readTree(true)).rows;
    } finally {
      await close();
    }
  }
  return { app, readTree, shutdown };
}
