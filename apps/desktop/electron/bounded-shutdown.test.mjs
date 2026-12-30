import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { boundedShutdown } from "./bounded-shutdown.mjs";

test("normal cleanup cancels the force-exit watchdog", async () => {
  let forced = false;
  await boundedShutdown(async () => {}, () => { forced = true; }, 10);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(forced, false);
});
test("a stuck cleanup cannot prevent the force-exit deadline", async () => {
  let finishCleanup = () => {}, force = () => {};
  const cleanup = new Promise(resolve => { finishCleanup = () => resolve(undefined); });
  const forced = new Promise(resolve => { force = () => resolve("forced"); });
  const operation = boundedShutdown(() => cleanup, force, 10);
  assert.equal(await forced, "forced");
  finishCleanup(); await operation;
});

const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
function quitFixture(overrides = {}) {
  const events = [];
  const app = new EventEmitter();
  const context = {
    app, process: { platform: "darwin" }, shutdownApproved: true, appIsQuitting: true,
    runtimeDisposedForQuit: false, runtimeDisposeInProgress: false,
    runtimeManager: { dispose: async () => { events.push("disposed"); } },
    loadMacBridge() {
      events.push("loaded");
      return { assistQuit: () => { events.push("assist"); } };
    },
    ...overrides,
  };
  const source = main.slice(main.indexOf("async function disposeRuntimeBeforeQuit()"), main.indexOf("function assertLegalworkServerReady("));
  const dispose = runInNewContext(source + "\ndisposeRuntimeBeforeQuit", context);
  return { app, context, dispose, events };
}

test("the native hint waits for completed disposal and final, successful quit", async () => {
  const { app, context, dispose, events } = quitFixture();
  const cleanup = dispose();
  app.emit("quit", {}, 0);
  assert.deepEqual(events, ["disposed"]);
  await cleanup;
  await dispose();
  assert.equal(context.runtimeDisposedForQuit, true);
  app.emit("before-quit");
  app.emit("will-quit");
  assert.deepEqual(events, ["disposed", "loaded"]);
  app.emit("quit", {}, 0);
  app.emit("quit", {}, 0);
  assert.deepEqual(events, ["disposed", "loaded", "assist"]);
});

test("no hint for cancelled, failed, unrelated or non-macOS exits", async () => {
  for (const overrides of [
    { shutdownApproved: false }, { appIsQuitting: false }, { process: { platform: "win32" } },
    { process: { platform: "linux" } }, { runtimeManager: { dispose: async () => { throw Error("failed"); } } },
  ]) {
    const { app, context, dispose, events } = quitFixture(overrides);
    await dispose();
    app.emit("quit", {}, 0);
    assert.ok(!events.includes("loaded"));
    assert.equal(context.runtimeDisposedForQuit, true);
    assert.equal(context.runtimeDisposeInProgress, false);
  }
  const { app, dispose, events } = quitFixture();
  await dispose();
  app.emit("quit", {}, 1);
  assert.deepEqual(events, ["disposed", "loaded"]);
});

test("a missing or failing optional macOS bridge cannot block quitting", async () => {
  const fail = () => { throw Error("unavailable"); };
  for (const loadMacBridge of [fail, () => ({}), () => ({ assistQuit: fail })]) {
    const { app, context, dispose } = quitFixture({ loadMacBridge });
    await dispose();
    assert.equal(context.runtimeDisposedForQuit, true);
    assert.doesNotThrow(() => app.emit("quit", {}, 0));
  }
});

test("macOS assists only its own runnable background workers and releases their rights", { skip: process.platform !== "darwin" }, t => {
  const scratch = mkdtempSync(join(tmpdir(), "lawoss-quit-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const source = fileURLToPath(new URL("../native-notifications/quit-worker-assist.test.cc", import.meta.url));
  const binary = join(scratch, "worker-test");
  execFileSync("xcrun", ["clang++", "-std=c++17", "-Wall", "-Wextra", "-Werror", source, "-o", binary]);
  execFileSync(binary, [], { timeout: 20_000 });
});
