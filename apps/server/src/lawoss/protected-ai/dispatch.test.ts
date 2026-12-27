import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { ApprovalService } from "../../approvals.js";
import { sharedEngineEvents } from "../../engine-events.js";
import { DocumentPreparation } from "../../document-preparation/service.js";
import { OcrManager } from "../../ocr/manager.js";
import { LawossDocuments } from "../documents/service.js";
import { fakeEngineV2 } from "../test-support/fake-engine-v2.js";
import { syntheticHostConfig } from "../test-support/host-config.js";
import { ProtectedDocumentRuntime } from "./runtime.js";
import { protectedEngineFetch, registerProtectedRuntime } from "./dispatch.js";

async function eventFixture() {
  const {root, config} = await syntheticHostConfig();
  const approvals = new ApprovalService(config.approval);
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  const documents = new LawossDocuments(config, preparation);
  const runtime = new ProtectedDocumentRuntime({config, approvals, documents, getGuestBundle: async () => {throw new Error("No worker is requested by event subscription");}});
  const release = registerProtectedRuntime(config, runtime);
  return { root, config, async close() {
    release(); await runtime.close(); await documents.stop(); preparation.stop(); ocr.stop(); approvals.dispose();
    await rm(root, { recursive: true, force: true });
  } };
}

test.each(["/event", "/api/event"])("a completed native engine event stream (%s) ends the multiplexed SDK connection instead of waiting for an empty protected source", async path => {
  const { config, close } = await eventFixture();
  const receiver = Bun.serve({hostname: "127.0.0.1", port: 0, fetch: () => new Response('data: {"type":"ORIGINAL-NATIVE-EVENT"}\n\n', {headers: {"content-type": "text/event-stream"}})});
  try {
    const signal = AbortSignal.timeout(2000);
    const response = await protectedEngineFetch(config, "synthetic", fetch)(new Request(receiver.url.origin + path, {signal}));
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("ORIGINAL-NATIVE-EVENT");
    expect((await reader.read()).done).toBe(true);
    expect(signal.aborted).toBe(false);
  } finally { receiver.stop(true); await close(); }
});

test("windows share a private event client only for the same host, workspace and engine", async () => {
  const { root, config } = await syntheticHostConfig();
  try {
    const workspace = { id: "owner", name: "Synthetic", path: root, preset: "starter", workspaceType: "local" as const, baseUrl: "http://127.0.0.1:31234" };
    config.workspaces.push(workspace);
    const first = sharedEngineEvents(config, workspace);
    expect(sharedEngineEvents(config, workspace)).toBe(first);
    // The proxy resolves a fresh copy for each window.
    expect(sharedEngineEvents(config, { ...workspace })).toBe(first);
    expect(sharedEngineEvents(config, { ...workspace, path: join(root, "other") })).not.toBe(first);
    expect(sharedEngineEvents(config, { ...workspace, id: "other" })).not.toBe(first);
    expect(sharedEngineEvents({ ...config }, workspace)).not.toBe(first);
    const current = sharedEngineEvents(config, workspace);
    expect(current).toBe(first);
    workspace.baseUrl = "http://127.0.0.1:31235";
    expect(sharedEngineEvents(config, workspace)).not.toBe(current);
    const restarted = sharedEngineEvents(config, workspace);
    workspace.path = join(root, "moved");
    expect(sharedEngineEvents(config, workspace)).not.toBe(restarted);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a lagging window exceeds only its own SDK queue and a later window starts with a fresh handshake", async () => {
  const { root, config, close } = await eventFixture();
  const engine = fakeEngineV2();
  const workspace = { id: "owner", name: "Synthetic", path: root, preset: "starter", workspaceType: "local" as const, baseUrl: engine.url };
  config.workspaces.push(workspace);
  const controller = new AbortController();
  const open = () => sharedEngineEvents(config, { ...workspace }).event.subscribe({ signal: controller.signal })[Symbol.asyncIterator]();
  const fast = open(), slow = open();
  const frame = (sequence: number) => ({ type: "config.updated", data: { sequence } });
  try {
    for (const window of [fast, slow]) expect((await window.next()).value).toMatchObject({ type: "server.connected" });
    // OpenCode 2.1.4 allows 4096 queued events per subscriber. Drain the fast
    // window between bounded bursts, leaving the other window completely idle.
    for (let start = 0; start < 4097; start += 64) {
      const end = Math.min(start + 64, 4097);
      for (let i = start; i < end; i++) engine.emit(frame(i));
      for (let i = start; i < end; i++) expect((await fast.next()).value).toEqual(frame(i));
    }
    await expect(slow.next()).rejects.toThrow("4096-event capacity");
    const later = open();
    expect((await later.next()).value).toMatchObject({ type: "server.connected" });
    const pending = later.next();
    await later.return?.();
    expect((await pending).done).toBe(true);
    engine.emit(frame(4097));
    expect((await fast.next()).value).toEqual(frame(4097));
    expect(engine.requests.filter(request => request.path === "/api/event")).toHaveLength(1);
  } finally {
    controller.abort();
    try { await engine.stop(); } finally { await close(); }
  }
});
