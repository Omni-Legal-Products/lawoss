// The sampler creates the app suspended, assigns it to a private Windows job,
// then releases it. A launcher exiting early cannot hide its descendants.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { buildWindowsSampler, parseFootprints } from "./memory.mjs";

export async function launchWindows(root, executable, env, onOutput) {
  const helper = spawn(buildWindowsSampler(root), [executable], { env, windowsHide: true });
  const closed = once(helper, "close");
  closed.catch(() => {}); // Awaited on shutdown, including early startup failure.
  helper.stderr.on("data", onOutput);
  helper.stdin.on("error", () => { helper.kill(); });
  const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  async function line() {
    const { done, value } = await lines.next();
    if (done) throw new Error("Windows sampler disconnected");
    return value;
  }
  async function bounded(operation) {
    const deadline = setTimeout(() => helper.kill(), 10_000);
    try { return await operation(); }
    finally { clearTimeout(deadline); }
  }
  async function close() {
    helper.stdin.end();
    const [code] = await bounded(() => closed);
    if (code !== 0) throw new Error("Windows sampler failed");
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
      const rows = [];
      for (;;) {
        const row = await line();
        if (!row) break;
        if (rows.length >= 4096) throw new Error("Oversized process table");
        rows.push(row);
      }
      if (!rows.length && terminal) return { rows: [], footprints: new Map() };
      if (!rows.length) {
        await readExit();
        throw new Error("Application exited before measurement completed");
      }
      const result = parseFootprints(rows.join("\n"));
      if (!terminal && !result.footprints.has(pid)) await readExit();
      return result;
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
