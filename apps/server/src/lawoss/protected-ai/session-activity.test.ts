import { expect, test } from "bun:test";
import { readSessionActivity, type PendingActivity } from "./session-activity.js";

const running = { ses_one: { type: "running" } };
function fixture() {
  const first = Promise.withResolvers<Record<string, unknown>>();
  const started = Promise.withResolvers<void>();
  const entry = {
    sessionId: "ses_one", activityRevision: 1, busy: true, checks: 0, requests: 0,
    async assertCurrent() { entry.checks++; },
  };
  const session: typeof entry & { pendingActivity?: PendingActivity } = entry;
  const poll = (signal = new AbortController().signal) => readSessionActivity(session, signal, async () => {
    if (++entry.requests > 1) return {};
    started.resolve();
    return first.promise;
  });
  return { session, poll, started: started.promise, first };
}

test("overlapping snapshot and workspace status reads share only the current running request", async () => {
  const { session, poll, first, started } = fixture();
  const pair = Promise.all([poll(), poll()]);
  await started;
  expect(session.checks).toBe(2);
  expect(session.requests).toBe(1);
  first.resolve(running);
  expect(await pair).toEqual([running, running]);
  expect(session.pendingActivity).toBeUndefined();
  expect(await poll()).toEqual({});
  expect(session.requests).toBe(2);
});

for (const state of ["idle", "new tool", "terminal event"]) {
  test(`overlap gets fresh guest status after ${state}`, async () => {
    const { session, poll, first, started } = fixture();
    const pair = Promise.all([poll(), poll()]);
    await started;
    if (state === "new tool") session.activityRevision++;
    if (state === "terminal event") session.busy = false;
    const result = state === "idle" ? {} : running;
    first.resolve(result);
    expect(await pair).toEqual([result, {}]);
    expect(session.requests).toBe(2);
    expect(session.checks).toBe(3);
  });
}

test("a disconnected snapshot cannot cancel the workspace read or accumulate more waiters", async () => {
  const { session, poll, first, started } = fixture();
  const caller = new AbortController(), workspace = poll(), snapshot = poll(caller.signal);
  await started;
  caller.abort(new Error("left snapshot"));
  await expect(snapshot).rejects.toBe(caller.signal.reason);
  expect(session.requests).toBe(1);
  expect(await poll()).toEqual({});
  expect(session.requests).toBe(2);
  first.resolve(running);
  expect(await workspace).toEqual(running);
});

test("a disconnected workspace read cannot cancel an overlapping snapshot", async () => {
  const { session, poll, first, started } = fixture();
  const caller = new AbortController(), workspace = poll(caller.signal), snapshot = poll();
  await started;
  caller.abort(new Error("workspace left"));
  first.reject(caller.signal.reason);
  await expect(workspace).rejects.toBe(caller.signal.reason);
  expect(await snapshot).toEqual({});
  expect(session.requests).toBe(2);
  expect(session.pendingActivity).toBeUndefined();
});

test("a failed request is never retried or kept for a later poll", async () => {
  const { session, poll, first, started } = fixture();
  const results = Promise.allSettled([poll(), poll()]);
  await started;
  const reason = new Error("guest unavailable");
  first.reject(reason);
  expect(await results).toEqual([{ status: "rejected", reason }, { status: "rejected", reason }]);
  expect(session.requests).toBe(1);
  expect(session.pendingActivity).toBeUndefined();
  expect(await poll()).toEqual({});
});

test("a second caller cannot borrow the first caller's source authorization", async () => {
  const { session, poll, first, started } = fixture();
  const original = poll();
  await started;
  const changed = new Error("source changed");
  session.assertCurrent = async () => { throw changed; };
  await expect(poll()).rejects.toBe(changed);
  expect(session.requests).toBe(1);
  first.resolve(running);
  expect(await original).toEqual(running);
});
