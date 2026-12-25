import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { DynamicToolUIPart, UIMessage } from "ai";
import type { ViewGenerationChunk, ViewPreview, ViewRecord } from "@legalwork/types/views";
import { createLegalworkServerClient, type LegalworkServerClient } from "../src/app/lib/legalwork-server";
import { MessageListProvider } from "../src/components/chat/message-list-provider";
import type { ThreadStatus } from "../src/lib/messages";
import { retainViewChat } from "../src/lawoss/chat/view-generation-lifetime";
import { PanelTabDestinationProvider } from "../src/react-app/domains/session/panel/panel-tab-destination";
import { usePanelTabStore } from "../src/react-app/domains/session/panel/panel-tab-store";
import { useViewGenerations } from "../src/react-app/domains/views/use-view-generations";
import { useViewGenerationStore, viewGenerationId } from "../src/react-app/domains/views/view-generation";
import { syncViewGeneration } from "../src/react-app/domains/views/view-generation-sync";

const chat = { serverUrl: "http://127.0.0.1:4001", workspaceId: "demo", sessionId: "first" };
const id = viewGenerationId(chat.serverUrl, chat.sessionId, "call");
const pending = { type: "dynamic-tool", toolName: "view_create", toolCallId: "call", state: "input-streaming", input: {} } satisfies DynamicToolUIPart;
const preview: ViewPreview = { status: "preview", owner: { kind: "workspace", id: "demo" },
  input: { version: 1, title: "Test", mode: "report", catalog: "legalwork-1", program: 'root = Text("Test")', queries: {} } };
const done = { ...pending, state: "output-available", output: preview } satisfies DynamicToolUIPart;
const noop = () => {};
const entries = () => useViewGenerationStore.getState().entries;
function resetStores() {
  usePanelTabStore.setState({ sessions: {} });
  useViewGenerationStore.setState({ entries: {}, savedResults: {} });
}
beforeEach(resetStores);
afterEach(resetStores);

function Observer({ messages, status }: { messages: UIMessage[]; status: ThreadStatus }) {
  useViewGenerations(messages, status);
  return null;
}

test("view events are live only while needed and cancel retries, stale callbacks and snapshot reads", async () => {
  const page = new Window({ url: "http://localhost/" });
  const globals = { window: page, document: page.document, IS_REACT_ACT_ENVIRONMENT: true };
  const old = Object.keys(globals).map(key => ({ key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key) }));
  const streams: { receive: (chunk: ViewGenerationChunk) => void; signal: AbortSignal; disconnect: () => void }[] = [];
  const reads: (AbortSignal | undefined)[] = [];
  const client: LegalworkServerClient = {
    ...createLegalworkServerClient({ baseUrl: chat.serverUrl }),
    viewGenerationEvents: (_workspace, _session, receive, signal) => new Promise<void>(disconnect => {
      streams.push({ receive, signal, disconnect });
      signal.addEventListener("abort", () => disconnect(), { once: true });
      receive({ tool: "view_create", callId: "call", raw: JSON.stringify(preview.input) });
    }),
    getSessionSnapshot: (_workspace, _session, options) => new Promise((_, reject) => {
      reads.push(options?.signal);
      options?.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    }),
  };
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(document.createElement("div"));
    const render = (parts: UIMessage["parts"], status: ThreadStatus, sessionId = chat.sessionId) => act(async () => {
      root.render(<MessageListProvider workspaceId={chat.workspaceId} sessionId={sessionId} legalworkClient={client}
        showThinking={false} developerMode={false} displaySuggestions={false} providerConnectedCount={1} dispatchAction={noop}
        setPrompt={noop} onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop}>
        <PanelTabDestinationProvider destination={{ kind: "workspace", workspaceId: chat.workspaceId }} onOpen={noop}>
          <Observer messages={[{ id: "m", role: "assistant", parts }]} status={status} />
        </PanelTabDestinationProvider>
      </MessageListProvider>);
    });
    const tick = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    jest.useFakeTimers();
    try {
      await render([], "ready");
      await render([{ ...pending, toolName: "other" }], "streaming");
      expect(streams).toHaveLength(0);
      await render([pending], "streaming");
      expect(streams).toHaveLength(1);
      expect(entries()[id].program).toBe(preview.input.program);
      await render([pending], "retrying");
      expect(streams).toHaveLength(1);
      await act(async () => { streams[0].disconnect(); });
      await tick(2001);
      expect(streams).toHaveLength(2);
      await render([done], "streaming");
      expect(streams[1].signal.aborted).toBe(true);
      expect(entries()[id].preview).toEqual(preview);
      await tick(3000);
      expect(streams).toHaveLength(2);
      await render([pending], "streaming", "second");
      expect(entries()[id]).toBeUndefined();
      streams[1].receive({ tool: "view_create", callId: "call", raw: "{}" });
      expect(entries()[id]).toBeUndefined();
      await render([pending], "ready", "second");
      expect(streams[2].signal.aborted).toBe(true);
      await tick(301);
      expect(reads).toHaveLength(1);
      await render([pending], "streaming", "third");
      expect(reads[0]?.aborted).toBe(true);
      await act(async () => { streams[3].disconnect(); });
    } finally {
      await act(async () => root.unmount());
      await tick(3000);
      jest.useRealTimers();
    }
    expect(streams).toHaveLength(4);
    expect(streams[3].signal.aborted).toBe(true);
    expect(entries()).toEqual({});
  } finally {
    await page.happyDOM.close();
    for (const { key, descriptor } of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("a second observer and the last open panel protect a draft revision chain across project switches", async () => {
  const leave = retainViewChat(chat), leaveAgain = retainViewChat(chat);
  const scope = "workspace:demo";
  const edit = viewGenerationId(chat.serverUrl, chat.sessionId, "edit");
  const other = { ...chat, workspaceId: "other", serverUrl: "http://127.0.0.1:4002" };
  const otherId = viewGenerationId(other.serverUrl, other.sessionId, "call");
  await syncViewGeneration(chat, pending, tab => usePanelTabStore.getState().openTab(scope, tab));
  await syncViewGeneration(chat, done, noop);
  await syncViewGeneration(chat, { ...done, toolCallId: "edit", toolName: "view_update", output: { ...preview, replacesCallId: "call" } }, noop);
  await syncViewGeneration(chat, { ...done, toolCallId: "extra" }, noop);
  await syncViewGeneration(other, done, noop);
  leave();
  expect(Object.keys(entries())).toHaveLength(4);
  leaveAgain();
  expect(Object.keys(entries()).sort()).toEqual([id, edit, otherId].sort());
  expect(entries()[edit].preview?.replacesCallId).toBe("call");
  const leaveReturned = retainViewChat(chat);
  usePanelTabStore.getState().closeTab(scope, id);
  expect(entries()[id].preview).toEqual(preview);
  leaveReturned();
  expect(Object.keys(entries())).toEqual([otherId]);
});

test("saving retains identity and the original preview, without retaining a second program or saved data", async () => {
  const leave = retainViewChat(chat);
  await syncViewGeneration(chat, done, noop);
  const record: ViewRecord = { ...preview.input, owner: preview.owner, revision: "r1", updatedAt: 1,
    id: "11111111-1111-4111-8111-111111111111", program: "x".repeat(90_000),
    datasets: { query: { rows: [{ value: "x".repeat(60_000) }], total: 1, revision: "r", asOf: 1, truncated: false } } };
  useViewGenerationStore.getState().markSaved(id, record);
  expect(entries()[id].saved).toEqual(useViewGenerationStore.getState().savedResults[id]);
  expect(entries()[id].saved).not.toHaveProperty("datasets");
  expect(entries()[id].saved).not.toHaveProperty("program");
  expect(entries()[id].program).toBe("");
  expect(entries()[id].preview).toEqual(preview);
  leave();
  expect(entries()[id]).toBeUndefined();
  expect(useViewGenerationStore.getState().savedResults[id].id).toBe(record.id);
});

test("closing the last detached draft frees its payload without another chat render", async () => {
  const leave = retainViewChat(chat);
  await syncViewGeneration(chat, pending, tab => usePanelTabStore.getState().openTab("workspace:demo", tab));
  await syncViewGeneration(chat, done, noop);
  leave();
  expect(entries()[id].preview).toEqual(preview);
  usePanelTabStore.getState().closeTab("workspace:demo", id);
  expect(entries()).toEqual({});
});

test("a live dashboard keeps its label but drops the saved query and dataset payloads", async () => {
  const view: ViewRecord = { ...preview.input, mode: "dashboard", owner: preview.owner, revision: "r1", updatedAt: 1,
    id: "11111111-1111-4111-8111-111111111111", queries: { list: { fields: ["name"] } },
    datasets: { list: { rows: [{ name: "Synthetic" }], total: 1, revision: "r", asOf: 1, truncated: false } } };
  await syncViewGeneration(chat, { ...done, output: view }, noop);
  expect(entries()[id]).toMatchObject({ status: "saved", savedLive: true, program: "", saved: { id: view.id, mode: "dashboard" } });
  expect(entries()[id].saved).not.toHaveProperty("queries");
  expect(entries()[id].saved).not.toHaveProperty("datasets");
  expect(entries()[id].saved).not.toHaveProperty("program");
});

test("cancelled partial edits cannot open a panel after a switch", async () => {
  const controller = new AbortController();
  const opened: string[] = [];
  const edit = { ...pending, toolName: "view_update", input: { program: "draft" },
    callProviderMetadata: { opencode: { rawInput: JSON.stringify({ view_id: "file", program: "draft" }) } } };
  const inflight = syncViewGeneration(chat, edit, tab => opened.push(tab.id), controller.signal);
  controller.abort();
  await inflight;
  expect(opened).toEqual([]);
  expect(entries()[id].layoutEdit).toBeUndefined();
});
