import { expect, test } from "bun:test";
import type { SessionInboxEntry } from "@legalwork/types/scheduled-tasks";
import { RECENT_CHATS_WITH_LISTS, retryingSessionListIds, wantedSessionListIds } from "../src/react-app/shell/session-list-demand";
import { projectChatsUnread } from "../src/react-app/domains/session/sidebar/session-inbox-store";

const entry = (workspaceId: string, sessionId: string, updatedAt: number, assistantAt = updatedAt): SessionInboxEntry => ({ workspaceId, sessionId, updatedAt, assistantAt });
const workspaces = Array.from({ length: 300 }, (_, index) => ({ id: `local-${index}`, server: `ws_${index}` }));
const serverId = (workspace: { server: string }) => workspace.server;

test("only the open, expanded, recent-chat and pinned-chat projects need a chat list", () => {
  const entries: Record<string, SessionInboxEntry> = {
    a: entry("ws_7", "a", 100), b: entry("ws_8", "b", 50), old: entry("ws_9", "old", 1),
  };
  // Many newer chats in one project push the oldest chat out of the recent window.
  for (let index = 0; index < RECENT_CHATS_WITH_LISTS; index++) entries[`n${index}`] = entry("ws_5", `n${index}`, 1000 + index);
  const wanted = wantedSessionListIds({ workspaces, serverId, selectedWorkspaceId: "local-0", shown: { "local-3": true }, entries, pinnedSessionIds: ["old"] });
  expect([...wanted].sort()).toEqual(["local-0", "local-3", "local-5", "local-9"]);
});

test("with no chats anywhere only the open project's list is requested", () => {
  expect([...wantedSessionListIds({ workspaces, serverId, selectedWorkspaceId: "local-0", shown: {}, entries: {}, pinnedSessionIds: [] })]).toEqual(["local-0"]);
});

test("a project whose list was not loaded still shows unread chats from the inbox", () => {
  const state = { entries: { a: entry("ws_7", "a", 100) }, readAt: {}, trackingStartedAt: 0 };
  expect(projectChatsUnread(state, [], "ws_7")).toBe(true);
  expect(projectChatsUnread({ ...state, readAt: { a: 200 } }, [], "ws_7")).toBe(false);
  expect(projectChatsUnread(state, [], "ws_8")).toBe(false);
  // A loaded list decides by its own visible chats.
  expect(projectChatsUnread(state, [{ id: "b" }], "ws_7")).toBe(false);
  expect(projectChatsUnread(state, [{ id: "a" }], "ws_7")).toBe(true);
});

test("one inbox read covers all uncached chat lists and the next refresh reads fresh demand", () => {
  const cached = workspaces.map(({ id }, index) => ({ workspaceId: id, sessions: index === 4 ? ["chat"] : [] }));
  const loaded = new Set(["local-0", "local-3"]);
  let calls = 0;
  let shown = "local-7";
  const wanted = (id: string) => {
    calls++;
    return wantedSessionListIds({
      workspaces, serverId, selectedWorkspaceId: id, shown: { [shown]: true, "local-3": true, "local-4": true },
      entries: { recent: entry("ws_6", "recent", 1) }, pinnedSessionIds: [],
    });
  };
  expect(retryingSessionListIds(cached, "local-0", loaded, wanted)).toEqual(["local-0", "local-6", "local-7"]);
  expect(calls).toBe(1);
  shown = "local-5";
  expect(retryingSessionListIds(cached, "local-0", loaded, wanted)).toEqual(["local-0", "local-5", "local-6"]);
  expect(calls).toBe(2);
});

test("selected and already settled chat lists need no inbox lookup", () => {
  const cached = [
    { workspaceId: "selected", sessions: [] },
    { workspaceId: "settled", sessions: [] },
    { workspaceId: "populated", sessions: ["chat"] },
  ];
  const unexpected = () => { throw new Error("unexpected inbox lookup"); };
  expect(retryingSessionListIds(cached, "selected", new Set(["settled"]), unexpected)).toEqual(["selected"]);
  expect(retryingSessionListIds([], "", new Set(), unexpected)).toEqual([]);
});
