import { expect, test } from "bun:test";
import { readSessionMetadata, type MetadataOwner } from "./session-metadata.js";

function fixture() {
  const owner: MetadataOwner = { activityRevision: 7, tools: new Set() };
  const gate = Promise.withResolvers<string>();
  const signals: AbortSignal[] = [];
  const get = (caller = new AbortController(), accept = "application/json") =>
    readSessionMetadata(owner, accept, caller.signal, async signal => {
      signals.push(signal);
      const text = await gate.promise;
      return () => new Response(text);
    });
  return { owner, gate, signals, get };
}

test("last departure cancels its own revision and drains before cleanup", async () => {
  const { owner, gate, signals, get } = fixture();
  const a = new AbortController(), b = new AbortController();
  const one = get(a), two = get(b);
  owner.activityRevision++;
  const next = get(), other = get(undefined, "text/plain");
  expect(signals).toHaveLength(3);
  const stopped = Promise.allSettled([one, two]);
  a.abort(); b.abort();
  expect(await stopped).toEqual([
    { status: "rejected", reason: a.signal.reason },
    { status: "rejected", reason: b.signal.reason },
  ]);
  expect(signals.map(signal => signal.aborted)).toEqual([true, false, false]);
  expect(owner.tools.size).toBe(3);
  gate.resolve("new");
  expect(await (await next).text()).toBe("new");
  expect(await (await other).text()).toBe("new");
  expect(owner.tools.size).toBe(0);
});

test("an abandoned read is never reused and a failure never retried", async () => {
  const { owner, gate, signals, get } = fixture();
  const caller = new AbortController();
  const one = get(caller);
  caller.abort();
  await expect(one).rejects.toBe(caller.signal.reason);
  const two = get(), three = get();
  const failure = new Error("guest closed");
  const settled = Promise.allSettled([two, three]);
  gate.reject(failure);
  for (const result of await settled) expect(result).toEqual({ status: "rejected", reason: failure });
  expect(signals).toHaveLength(2);
  expect(owner.pendingMetadata).toBeUndefined();
  expect(owner.tools.size).toBe(0);
});
