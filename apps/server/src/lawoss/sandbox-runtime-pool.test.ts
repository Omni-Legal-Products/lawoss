import { expect, test } from "bun:test";
import { SandboxRuntimePool } from "./sandbox-runtime-pool.js";

type Runtime = { close(): Promise<void>; onClose(): void };

function fixture(gates: { boot?: Promise<void>; close?: Promise<void> } = {}) {
  const starting = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const calls = { starts: 0, closes: 0 };
  const start = async (onClose: () => void): Promise<Runtime> => {
    calls.starts++;
    starting.resolve();
    await gates.boot;
    return {
      onClose,
      async close() {
        calls.closes++;
        // SharedVmRuntime.stop notifies the owner before the child has exited.
        onClose();
        closing.resolve();
        await gates.close;
      },
    };
  };
  return { start, calls, starting: starting.promise, closing: closing.promise };
}

test("the same network mode reuses a warm VM until it exits", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const vm = fixture();
  const first = pool.acquire("app", false, vm.start);
  const warm = await first.ready;
  first.release();
  const second = pool.acquire("app", false, vm.start);
  expect(await second.ready).toBe(warm);
  second.release();
  expect(vm.calls).toEqual({ starts: 1, closes: 0 });

  warm.onClose();
  const fresh = pool.acquire("app", false, vm.start);
  expect(await fresh.ready).not.toBe(warm);
  expect(vm.calls.starts).toBe(2);
  fresh.release();
});

for (const direct of [true, false]) {
  test(`switching to ${direct ? "direct" : "restricted"} waits for exit and leaves other scopes independent`, async () => {
    const pool = new SandboxRuntimePool<Runtime>();
    const exit = Promise.withResolvers<void>();
    const old = fixture({ close: exit.promise });
    const next = fixture();
    const other = fixture();
    const previous = pool.acquire("app", !direct, old.start);
    const retired = await previous.ready;
    previous.release();
    const independent = pool.acquire("other", !direct, other.start);
    const original = await independent.ready;
    independent.release();

    const first = pool.acquire("app", direct, next.start);
    await old.closing;
    const second = pool.acquire("app", direct, next.start);
    const switchingBack = pool.acquire("app", !direct, old.start);
    const unrelated = pool.acquire("other", !direct, other.start);
    try {
      expect(await unrelated.ready).toBe(original);
      expect(other.calls).toEqual({ starts: 1, closes: 0 });
      expect(next.calls.starts).toBe(0);
      expect(old.calls.starts).toBe(1);
    } finally {
      unrelated.release();
      exit.resolve();
    }
    expect(await first.ready).toBe(await second.ready);
    expect(await switchingBack.ready).not.toBe(retired);
    expect(next.calls).toEqual({ starts: 1, closes: 0 });
    expect(old.calls).toEqual({ starts: 2, closes: 1 });
    first.release();
    second.release();
    switchingBack.release();
  });
}

test("cancelling one pending request leaves its sibling protected through execution", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const boot = Promise.withResolvers<void>();
  const restricted = fixture({ boot: boot.promise });
  const direct = fixture();
  const cancelled = pool.acquire("app", false, restricted.start);
  const running = pool.acquire("app", false, restricted.start);
  await restricted.starting;
  cancelled.release();
  cancelled.release();
  const parallel = pool.acquire("app", true, direct.start);
  const peer = await parallel.ready;
  expect(restricted.calls).toEqual({ starts: 1, closes: 0 });
  boot.resolve();
  const runtime = await running.ready;
  expect(runtime).toBe(await cancelled.ready);
  parallel.release();

  const later = pool.acquire("app", true, direct.start);
  expect(await later.ready).toBe(peer);
  expect(peer).not.toBe(runtime);
  expect(restricted.calls.closes).toBe(0);
  later.release();
  running.release();

  const reuse = pool.acquire("app", true, direct.start);
  expect(await reuse.ready).toBe(peer);
  expect(restricted.calls.closes).toBe(1);
  expect(direct.calls).toEqual({ starts: 1, closes: 0 });
  reuse.release();
});

test("a fast second close cannot let startup or shutdown overtake the first exit", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const exit = Promise.withResolvers<void>();
  const slow = fixture({ close: exit.promise });
  const fast = fixture();
  const restricted = pool.acquire("app", false, slow.start);
  const direct = pool.acquire("app", true, fast.start);
  await Promise.all([restricted.ready, direct.ready]);
  restricted.release();
  direct.release();

  // Reuse and immediately release the direct VM while the restricted VM exits.
  pool.acquire("app", true, fast.start).release();
  await slow.closing;
  const replacement = pool.acquire("app", false, slow.start);
  await fast.closing;
  let closed = false;
  const finished = pool.waitForClosures().then(() => { closed = true; });
  try {
    // Let every continuation of the already-resolved fast close run.
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(slow.calls.starts).toBe(1);
    expect(closed).toBe(false);
  } finally { exit.resolve(); }
  await Promise.all([finished, replacement.ready]);
  expect(slow.calls.starts).toBe(2);
  replacement.release();
});

test("a failed boot and its late close notification cannot evict the replacement", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const failure = new Error("boot failed");
  const failedOwner = Promise.withResolvers<() => void>();
  const failed = pool.acquire("app", false, async onClose => {
    failedOwner.resolve(onClose);
    throw failure;
  });
  await expect(failed.ready).rejects.toBe(failure);
  const vm = fixture();
  const next = pool.acquire("app", false, vm.start);
  const replacement = await next.ready;
  failed.release();
  (await failedOwner.promise)();
  const current = pool.acquire("app", false, vm.start);
  expect(await current.ready).toBe(replacement);
  expect(vm.calls).toEqual({ starts: 1, closes: 0 });
  next.release();
  current.release();
});

test("drain detaches warm and booting runtimes once, including their late callbacks", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const boot = Promise.withResolvers<void>();
  const pending = fixture({ boot: boot.promise });
  const vm = fixture();
  const cached = pool.acquire("app", false, vm.start);
  const warm = await cached.ready;
  cached.release();
  const old = pool.acquire("other", true, pending.start);
  await pending.starting;
  const detached = pool.drain();
  expect(detached).toHaveLength(2);
  expect(pool.drain()).toEqual([]);
  const fresh = pool.acquire("other", true, vm.start);
  const replacement = await fresh.ready;
  boot.resolve();
  const retired = await old.ready;
  old.release();
  const drained = await Promise.all(detached);
  expect(drained).toContain(warm);
  expect(drained).toContain(retired);
  await Promise.all(drained.map(runtime => runtime.close()));
  expect(pending.calls.closes).toBe(1);
  expect(vm.calls.closes).toBe(1);
  fresh.release();
  const remaining = await Promise.all(pool.drain());
  expect(remaining).toHaveLength(1);
  expect(remaining[0]).toBe(replacement);
});

test("shutdown prevents a replacement from starting after the previous VM exits", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const exit = Promise.withResolvers<void>();
  const vm = fixture({ close: exit.promise });
  const first = pool.acquire("app", false, vm.start);
  await first.ready;
  first.release();
  const queued = pool.acquire("app", true, vm.start);
  await vm.closing;
  const drained = pool.drain();
  exit.resolve();
  await expect(queued.ready).rejects.toThrow();
  await Promise.allSettled(drained);
  expect(vm.calls).toEqual({ starts: 1, closes: 1 });
  queued.release();
});

test("the last cancelled boot is retired before starting the opposite mode", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const boot = Promise.withResolvers<void>();
  const abandoned = fixture({ boot: boot.promise });
  const next = fixture();
  const old = pool.acquire("app", false, abandoned.start);
  await abandoned.starting;
  old.release();
  const replacement = pool.acquire("app", true, next.start);
  boot.resolve();
  await replacement.ready;
  expect(abandoned.calls).toEqual({ starts: 1, closes: 1 });
  expect(next.calls.starts).toBe(1);
  replacement.release();
});
