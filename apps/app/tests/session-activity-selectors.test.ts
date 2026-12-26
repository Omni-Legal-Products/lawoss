import { expect, test } from "bun:test";
import { hasActiveRun, hasLiveSessionActivity } from "../src/react-app/domains/session/status/session-activity-selectors";
import { useSessionActivityStore as activity } from "../src/react-app/domains/session/status/session-activity-store";

test("background work and reload protection follow different sessions through disconnect and retry", () => {
  const { recordsByWorkspaceId, statusesByWorkspaceId } = activity.getState();
  const flags = () => {
    const current = activity.getState();
    return [hasActiveRun(current.recordsByWorkspaceId), hasLiveSessionActivity(current.statusesByWorkspaceId)];
  };
  try {
    activity.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
    const store = activity.getState();
    expect(flags()).toEqual([false, false]);
    store.setRunStatus("one", "chat", "busy");
    expect(flags()).toEqual([true, true]);
    store.markAssistantOutput("one", "chat");
    expect(flags()).toEqual([true, true]);
    store.setWaitingRequest("one", "chat", "permission", "ask", true);
    store.setRunStatus("one", "chat", "idle");
    expect(flags()).toEqual([false, true]);
    store.setRunStatus("two", "chat", "retry");
    expect(flags()).toEqual([true, true]);
    store.replaceWaitingRequests("one", "chat", "permission", []);
    expect(flags()).toEqual([true, true]);
    store.setError("two", "chat", "Connection lost");
    expect(flags()).toEqual([false, false]);
    store.setRunStatus("two", "chat", "busy");
    expect(flags()).toEqual([true, true]);
    store.setCompacting("one", "chat", true);
    store.removeSession("two", "chat");
    expect(flags()).toEqual([false, true]);
    store.removeSession("one", "chat");
    expect(flags()).toEqual([false, false]);
  } finally {
    activity.setState({ recordsByWorkspaceId, statusesByWorkspaceId });
  }
});

test("recheck the last matching session without visiting the whole account on every delta", () => {
  let visits = 0;
  const older = { get idle() { visits++; return { runActive: false }; } };
  const rooms = { older, current: { chat: { runActive: true } } };
  expect(hasActiveRun(rooms)).toBe(true);
  visits = 0;
  expect(hasActiveRun({ ...rooms, current: { chat: { runActive: true } } })).toBe(true);
  expect(visits).toBe(0);
  expect(hasActiveRun({ ...rooms, current: { chat: { runActive: false } } })).toBe(false);
  expect(visits).toBe(1);

  const statuses = { older: { get idle() { visits++; return "idle" as const; } }, current: { chat: "thinking" } } as const;
  expect(hasLiveSessionActivity(statuses)).toBe(true);
  visits = 0;
  expect(hasLiveSessionActivity({ ...statuses, current: { chat: "waiting" } })).toBe(true);
  expect(visits).toBe(0);
  expect(hasLiveSessionActivity({ ...statuses, current: { chat: "error" } })).toBe(false);
  expect(visits).toBe(1);
});

test("a removed or inherited match cannot block reload, including after a store reset", () => {
  const busy = { chat: "thinking" } as const;
  expect(hasLiveSessionActivity({ project: busy })).toBe(true);
  expect(hasLiveSessionActivity(Object.create({ project: busy }))).toBe(false);
  expect(hasLiveSessionActivity({ project: busy })).toBe(true);
  expect(hasLiveSessionActivity({ project: Object.create(busy) })).toBe(false);
  expect(hasLiveSessionActivity({ project: busy })).toBe(true);
  expect(hasLiveSessionActivity({ project: Object.defineProperty({}, "chat", { value: "waiting" }) })).toBe(false);
  expect(hasLiveSessionActivity({ project: { chat: "responding" } })).toBe(true);
  expect(hasLiveSessionActivity({ project: { chat: "error" }, other: { run: "compacting" } })).toBe(true);
  expect(hasLiveSessionActivity({})).toBe(false);
});
