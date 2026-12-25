import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { SharedVmRuntime } from "./runtime.js";
import { shutdownSandboxRuntimes } from "./vm.js";

const fixture = `
const { encodeFrame, FrameDecoder } = require(${JSON.stringify(fileURLToPath(new URL("./protocol.ts", import.meta.url)))});
process.stdout.write(encodeFrame({protocol: 5}));
const decoder = new FrameDecoder();
process.stdin.on('data', chunk => decoder.push(chunk, message => {
  if (message.op === 'run' && message.config.drop) {
    const ready = encodeFrame({run: message.run, payload: {event: 'ready'}});
    const frame = encodeFrame({run: message.run, payload: {event: 'request', body: 'partial'}});
    // Wait for the host to acknowledge the complete event, not a stdout write callback.
    process.stdout.write(Buffer.concat([ready, frame.subarray(0, -1)]));
    return;
  }
  if (message.op === 'reply' && message.payload.drop) process.exit(0);
  if (message.op === 'run') setTimeout(() => {
    process.stdout.write(encodeFrame({run: message.run, payload: {event: 'exit'}}));
  }, message.config.delay || 0);
  if (message.op === 'cancel') process.stdout.write(encodeFrame({run: message.run, payload: {event: 'exit'}}));
}));`;

async function runtime(needsMemory: () => Promise<boolean>, idleMs = 1000) {
  const directory = await mkdtemp(join(tmpdir(), "sandbox-lifecycle-"));
  let closed = false;
  const vm = new SharedVmRuntime(process.execPath, ["-e", fixture], directory, join(directory, "console.log"),
    () => { closed = true; }, undefined, { idleMs, pressurePollMs: 10, needsMemory });
  await vm.waitUntilReady();
  const run = (milliseconds = 0, signal = new AbortController().signal) => vm.execute({ delay: milliseconds }, signal,
    (_event, _reply, finish) => finish());
  return { vm, run, isClosed: () => closed };
}

test("reusing an idle runtime resets its shutdown deadline", async () => {
  const f = await runtime(async () => false, 200);
  try {
    await f.run();
    await delay(120);
    await f.run();
    await delay(120);
    expect(f.isClosed()).toBe(false);
    await delay(130);
    expect(f.isClosed()).toBe(true);
  } finally { await f.vm.close(); }
});

test("memory pressure releases an idle VM without waiting for the warm timeout", async () => {
  const f = await runtime(async () => true);
  try {
    await f.run();
    await delay(100);
    expect(f.isClosed()).toBe(true);
  } finally { await f.vm.close(); }
});

test("an unused boot also expires when all callers cancelled before it became ready", async () => {
  const f = await runtime(async () => false, 100);
  try {
    await delay(200);
    expect(f.isClosed()).toBe(true);
  } finally { await f.vm.close(); }
});

test("a delayed memory-pressure sample cannot kill a newly active command", async () => {
  let sampled: () => void = () => {}, resolvePressure: (value: boolean) => void = () => {};
  const sample = new Promise<void>((resolve) => { sampled = resolve; });
  const pressure = new Promise<boolean>((resolve) => { resolvePressure = resolve; });
  const f = await runtime(() => { sampled(); return pressure; });
  try {
    await f.run();
    await sample;
    const active = f.run(200);
    resolvePressure(true);
    await delay(80);
    expect(f.isClosed()).toBe(false);
    await active;
    await delay(80);
    expect(f.isClosed()).toBe(true);
  } finally { resolvePressure(false); await f.vm.close(); }
});

test("shutdown closes a runtime that has not finished booting", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sandbox-boot-"));
  const vm = new SharedVmRuntime(process.execPath, ["-e", "setInterval(() => {}, 1000)"], directory, join(directory, "console.log"),
    () => {}, undefined, undefined, 60_000);
  const started = Date.now();
  await shutdownSandboxRuntimes([vm.waitUntilReady().then(() => vm)], [vm]);
  expect(Date.now() - started).toBeLessThan(5_000);
});

test("cancellation completes without discarding the healthy shared runtime", async () => {
  const f = await runtime(async () => false);
  try {
    const controller = new AbortController();
    const active = f.run(200, controller.signal);
    controller.abort(new Error("cancelled"));
    await expect(active).rejects.toThrow("cancelled");
    await f.run();
    expect(f.isClosed()).toBe(false);
  } finally { await f.vm.close(); }
});

test("a dropped guest pipe fails the run without publishing the partial request", async () => {
  const f = await runtime(async () => false);
  const received: unknown[] = [];
  const watchdog = setTimeout(() => f.vm.stop(new Error("Guest did not disconnect after acknowledgement")), 3000);
  try {
    const active = f.vm.execute({ drop: true }, new AbortController().signal, (event, reply) => {
      received.push(event);
      if (received.length === 1) void reply({ drop: true }).catch(error => f.vm.stop(error));
    });
    await expect(active).rejects.toThrow("Protected runtime stopped unexpectedly");
    expect(received).toEqual([{ event: "ready" }]);
    expect(f.isClosed()).toBe(true);
  } finally {
    clearTimeout(watchdog);
    await f.vm.close();
  }
});
