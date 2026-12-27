import { afterEach, expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest,
  snapshotKey, trackWorkspaceSessionSync, transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";

const cache = getReactQueryClient();
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  cache.clear();
});

function fixture(workspaceId: string) {
  const input = { workspaceId, baseUrl: "http://127.0.0.1:9", legalworkToken: "synthetic" };
  const dispose = __createWorkspaceSessionSyncForTest(input);
  cleanups.push(dispose);
  function session(sessionID: string) {
    const release = trackWorkspaceSessionSync(input, sessionID);
    let id = 0;
    const event = () => ({ id: String(++id), created: id, durable: { aggregateID: sessionID, seq: id, version: 1 as const } });
    const data = (assistantMessageID = "reply", ordinal = 0) => ({ sessionID, assistantMessageID, ordinal });
    const key = transcriptKey(workspaceId, sessionID);
    return {
      release, key, snapshot: snapshotKey(workspaceId, sessionID),
      messages: () => cache.getQueryData<UIMessage[]>(key),
      parts: () => cache.getQueryData<UIMessage[]>(key)?.[0]?.parts,
      start: (kind: "text" | "reasoning" = "text", ordinal = 0) => __applySessionSyncEventForTest(input,
        { ...event(), type: `session.${kind}.started`, data: data("reply", ordinal) }),
      delta: (delta: string, kind: "text" | "reasoning" = "text", messageId = "reply") => __applySessionSyncEventForTest(input,
        { ...event(), type: `session.${kind}.delta`, data: { ...data(messageId), delta } }),
      end: (text: string, kind: "text" | "reasoning" = "text", ordinal = 0) => __applySessionSyncEventForTest(input,
        { ...event(), type: `session.${kind}.ended`, data: { ...data("reply", ordinal), text } }),
      reconnect: () => __applySessionSyncEventForTest(input, { ...event(), type: "server.connected", data: {} }),
      idle: () => __applySessionSyncEventForTest(input, { ...event(), type: "session.idle", data: { sessionID } }),
      remove: () => __applySessionSyncEventForTest(input, { ...event(), type: "session.deleted", data: { sessionID } }),
    };
  }
  return { session, dispose };
}

test("unmatched chunks across frames trigger one exact snapshot refresh without creating empty messages", async () => {
  const { session } = fixture("orphan-recovery");
  const a = session("a"), b = session("b");
  let reads = 0;
  const observer = new QueryObserver(cache, { queryKey: a.snapshot, initialData: 0, staleTime: Infinity,
    queryFn: async () => ++reads });
  cleanups.push(observer.subscribe(() => {}));
  cache.setQueryData(b.snapshot, 0);
  for (let frame = 0; frame < 5; frame++) {
    for (let index = 0; index < 64; index++) a.delta("unknown", "reasoning", `m-${frame}-${index}`);
    await Bun.sleep(0);
  }
  expect(reads).toBe(1);
  expect(cache.getQueryState(b.snapshot)?.isInvalidated).toBe(false);
  expect(a.messages()).toBeUndefined();
  a.start();
  a.delta("visible");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([{ type: "text", text: "visible" }]);
  a.end("visible");
  a.idle();
  await Bun.sleep(0);
  expect(reads).toBe(2);
});

test("authoritative end without a start creates one complete part and late replay cannot reopen it", async () => {
  const a = fixture("orphan-replay").session("a");
  a.end("full answer");
  a.start();
  a.delta("late");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([{ type: "text", state: "done", text: "full answer" }]);
  a.end("full answer");
  a.delta("late again");
  await Promise.resolve();
  expect(a.messages()).toHaveLength(1);
  expect(a.parts()).toHaveLength(1);
  expect(a.parts()?.[0]).toMatchObject({ text: "full answer", state: "done" });
});

test("early fragments do not mix reasoning and text or duplicate the authoritative final text", async () => {
  const a = fixture("orphan-before-start").session("a");
  a.delta("private", "reasoning");
  a.delta("earlier ");
  await Promise.resolve();
  a.end("private plan", "reasoning");
  a.start();
  a.delta("partial");
  a.end("earlier partial");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([
    { type: "reasoning", text: "private plan", state: "done" },
    { type: "text", text: "earlier partial", state: "done" },
  ]);
});

test("a delayed flush cannot repopulate deleted sessions or a disposed workspace", async () => {
  const { session, dispose } = fixture("orphan-dispose");
  const a = session("a"), b = session("b");
  a.start(); a.delta("deleted"); a.remove();
  b.start(); b.delta("old workspace");
  dispose();
  cache.removeQueries({ queryKey: b.key });
  const next = fixture("orphan-dispose").session("b");
  next.start(); next.delta("new workspace");
  await Promise.resolve();
  expect(a.messages()).toBeUndefined();
  expect(next.parts()).toMatchObject([{ text: "new workspace" }]);
});

test("a burst flushes before the next frame and the previous live session keeps its own ordered text", async () => {
  const { session } = fixture("orphan-burst");
  const a = session("a");
  a.start();
  a.release();
  const b = session("b");
  b.start();
  const big = "z".repeat(160_000);
  b.delta(big);
  expect(b.parts()?.[0]).toMatchObject({ text: big });
  const chunks = Array.from({ length: 1_025 }, (_, i) => String(i % 10));
  for (const chunk of chunks) a.delta(chunk);
  const firstBatch = a.parts()?.[0];
  expect(firstBatch?.type === "text" && firstBatch.text.startsWith("0123456789")).toBe(true);
  b.delta(" last");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([{ text: chunks.join("") }]);
  expect(b.parts()).toMatchObject([{ text: big + " last" }]);
});

test("the frame boundary does not determine whether an undeclared prefix gets replayed", async () => {
  const a = fixture("orphan-in-frame").session("a");
  a.delta("unknown prefix ");
  a.start();
  a.delta("visible");
  a.start();
  a.delta(" tail");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([{ type: "text", text: "visible tail" }]);
  a.end("unknown prefix visible tail");
  expect(a.parts()).toMatchObject([{ state: "done", text: "unknown prefix visible tail" }]);
});

test("a terminal event owns the refresh when an undeclared chunk is still queued", async () => {
  const a = fixture("orphan-terminal").session("a");
  let reads = 0;
  const observer = new QueryObserver(cache, { queryKey: a.snapshot, initialData: 0, staleTime: Infinity,
    queryFn: async () => ++reads });
  cleanups.push(observer.subscribe(() => {}));
  a.delta("without a declaration");
  a.idle();
  await Bun.sleep(0);
  expect(reads).toBe(1);
  expect(a.messages()).toBeUndefined();
});

test("an end arriving in the same frame supplies the missing text directly", async () => {
  const a = fixture("orphan-in-frame-end").session("a");
  cache.setQueryData(a.snapshot, 0);
  a.delta("early");
  a.end("early answer");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([{ state: "done", text: "early answer" }]);
  expect(cache.getQueryState(a.snapshot)?.isInvalidated).toBe(false);
});

test("the pending prefix is committed once when the connection restarts", async () => {
  const a = fixture("orphan-connection").session("a");
  a.start();
  a.delta("visible");
  a.reconnect();
  expect(a.parts()).toMatchObject([{ text: "visible" }]);
  a.delta(" tail");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([{ text: "visible tail" }]);
});

test("a missing ordinal cannot write into a different live part", async () => {
  const a = fixture("orphan-ordinal").session("a");
  a.start("text", 1);
  a.delta("belongs to ordinal zero");
  await Promise.resolve();
  expect(a.parts()).toMatchObject([{ text: "" }]);
  a.end("full text", "text", 1);
  expect(a.parts()).toMatchObject([{ text: "full text", state: "done" }]);
});
