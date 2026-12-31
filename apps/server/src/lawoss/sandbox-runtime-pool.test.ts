import { expect, test } from "bun:test";
import { SandboxRuntimePool, type SandboxMode } from "./sandbox-runtime-pool.js";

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
  const first = pool.acquire("app", "restricted", vm.start);
  const warm = await first.ready;
  first.release();
  const second = pool.acquire("app", "restricted", vm.start);
  expect(await second.ready).toBe(warm);
  second.release();
  expect(vm.calls).toEqual({ starts: 1, closes: 0 });

  warm.onClose();
  const fresh = pool.acquire("app", "restricted", vm.start);
  expect(await fresh.ready).not.toBe(warm);
  expect(vm.calls.starts).toBe(2);
  fresh.release();
});

const transitions: [SandboxMode, SandboxMode][] = [
  ["direct", "restricted"], ["restricted", "direct"],
  ["protected", "restricted"], ["restricted", "protected"],
  ["direct", "protected"], ["protected", "direct"],
];
for (const [mode, otherMode] of transitions) {
  test(`switching to ${mode} from ${otherMode} waits for exit and leaves other scopes independent`, async () => {
    const pool = new SandboxRuntimePool<Runtime>();
    const exit = Promise.withResolvers<void>();
    const old = fixture({ close: exit.promise });
    const next = fixture();
    const other = fixture();
    const previous = pool.acquire("app", otherMode, old.start);
    const retired = await previous.ready;
    previous.release();
    const independent = pool.acquire("other", otherMode, other.start);
    const original = await independent.ready;
    independent.release();

    const first = pool.acquire("app", mode, next.start);
    await old.closing;
    const second = pool.acquire("app", mode, next.start);
    const switchingBack = pool.acquire("app", otherMode, old.start);
    const unrelated = pool.acquire("other", otherMode, other.start);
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
  const cancelled = pool.acquire("app", "restricted", restricted.start);
  const running = pool.acquire("app", "restricted", restricted.start);
  await restricted.starting;
  cancelled.release();
  cancelled.release();
  const parallel = pool.acquire("app", "direct", direct.start);
  const peer = await parallel.ready;
  expect(restricted.calls).toEqual({ starts: 1, closes: 0 });
  boot.resolve();
  const runtime = await running.ready;
  expect(runtime).toBe(await cancelled.ready);
  parallel.release();

  const later = pool.acquire("app", "direct", direct.start);
  expect(await later.ready).toBe(peer);
  expect(peer).not.toBe(runtime);
  expect(restricted.calls.closes).toBe(0);
  later.release();
  running.release();

  const reuse = pool.acquire("app", "direct", direct.start);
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
  const restricted = pool.acquire("app", "restricted", slow.start);
  const direct = pool.acquire("app", "direct", fast.start);
  await Promise.all([restricted.ready, direct.ready]);
  restricted.release();
  direct.release();

  // Reuse and immediately release the direct VM while the restricted VM exits.
  pool.acquire("app", "direct", fast.start).release();
  await slow.closing;
  const replacement = pool.acquire("app", "restricted", slow.start);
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
  const failed = pool.acquire("app", "restricted", async onClose => {
    failedOwner.resolve(onClose);
    throw failure;
  });
  await expect(failed.ready).rejects.toBe(failure);
  const vm = fixture();
  const next = pool.acquire("app", "restricted", vm.start);
  const replacement = await next.ready;
  failed.release();
  (await failedOwner.promise)();
  const current = pool.acquire("app", "restricted", vm.start);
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
  const cached = pool.acquire("app", "restricted", vm.start);
  const warm = await cached.ready;
  cached.release();
  const old = pool.acquire("other", "direct", pending.start);
  await pending.starting;
  const detached = pool.drain();
  expect(detached).toHaveLength(2);
  expect(pool.drain()).toEqual([]);
  const fresh = pool.acquire("other", "direct", vm.start);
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
  const first = pool.acquire("app", "restricted", vm.start);
  await first.ready;
  first.release();
  const queued = pool.acquire("app", "direct", vm.start);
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
  const old = pool.acquire("app", "restricted", abandoned.start);
  await abandoned.starting;
  old.release();
  const replacement = pool.acquire("app", "direct", next.start);
  boot.resolve();
  await replacement.ready;
  expect(abandoned.calls).toEqual({ starts: 1, closes: 1 });
  expect(next.calls.starts).toBe(1);
  replacement.release();
});

test("protected engines share their own VM and the pool never boots a third guest", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const engine = fixture(), scripts = fixture(), outbound = fixture();
  const first = pool.acquire("app", "protected", engine.start);
  const local = pool.acquire("app", "restricted", scripts.start);
  const second = pool.acquire("app", "protected", engine.start);
  expect(await first.ready).toBe(await second.ready);
  expect(await first.ready).not.toBe(await local.ready);
  first.release();
  const busy = pool.acquire("app", "direct", outbound.start);
  await expect(busy.ready).rejects.toThrow("Both sandbox environments are in use");
  busy.release();
  expect(outbound.calls.starts).toBe(0);
  expect(engine.calls).toEqual({ starts: 1, closes: 0 });
  expect(scripts.calls.closes).toBe(0);
  second.release();
  local.release();
  const direct = pool.acquire("app", "direct", outbound.start);
  await direct.ready;
  expect(engine.calls.closes).toBe(1);
  expect(scripts.calls.closes).toBe(1);
  direct.release();
});

test("switching profiles waits for both idle processes and ignores a retired owner's callback", async () => {
  const pool = new SandboxRuntimePool<Runtime>();
  const exit = Promise.withResolvers<void>();
  const restricted = fixture({ close: exit.promise });
  const direct = fixture();
  const engine = fixture();
  const a = pool.acquire("app", "restricted", restricted.start);
  const b = pool.acquire("app", "direct", direct.start);
  const [retired] = await Promise.all([a.ready, b.ready]);
  a.release();
  b.release();
  const next = pool.acquire("app", "protected", engine.start);
  try {
    await Promise.all([restricted.closing, direct.closing]);
    expect(engine.calls.starts).toBe(0);
  } finally { exit.resolve(); }
  const warm = await next.ready;
  next.release();
  retired.onClose();
  const reuse = pool.acquire("app", "protected", engine.start);
  expect(await reuse.ready).toBe(warm);
  reuse.release();
});
