import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApprovalService } from "../../approvals.js";
import { DocumentPreparation } from "../../document-preparation/service.js";
import { OcrManager } from "../../ocr/manager.js";
import { closeOrgPolicyRuntime } from "../../org-policy.js";
import { GLOBAL_PROVIDERS_ID, runtimeStorageDir, writeRuntimeOpencodeConfig } from "../../runtime-opencode-config-store.js";
import { LawossDocuments } from "../documents/service.js";
import { syntheticHostConfig } from "../test-support/host-config.js";
import { ProtectedDocumentRuntime } from "./runtime.js";
import { ProtectedSessionStore } from "./persisted-state.js";
import type { ProtectedVmOpen } from "./vm-engine.js";
import { nativeRow } from "../test-support/native-config.js";
import { fakeProtectedGuest, guestSession, GUEST_DIRECTORY } from "../test-support/protected-guest.js";

test.each(["different client", "same client", "running turn", "fresh session", "newer activity", "busy guest", "probe failure", "cancelled probe"])(
  "second admission retires only a finished worker from another project (%s)", async scenario => {
  const { config, root } = await syntheticHostConfig();
  const project = (id: string) => ({ id, name: id, path: join(root, id), preset: "", workspaceType: "local" as const });
  const first = project("first"), other = project("other");
  config.workspaces = [first, other];
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  let inspections = 0;
  const documents = new LawossDocuments(config, preparation, undefined, async workspace => {
    if (workspace.id === first.id) inspections++;
    return [];
  });
  const approvals = new ApprovalService({ mode: "auto", timeoutMs: 1000 }, async () => "allow");
  const measurements = { engineSha256: "a".repeat(64), runtimeManifestSha256: "b".repeat(64), pluginSha256: "c".repeat(64), configSha256: "d".repeat(64), launcherSha256: "e".repeat(64) };
  const database = new Database(join(root, "checkpoint.sqlite")); database.exec("CREATE TABLE protocol_fixture(id TEXT)"); database.close();
  const bytes = await readFile(join(root, "checkpoint.sqlite"));
  const checkpoint = { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  const events: string[] = [];
  const waiting = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const owner = Promise.withResolvers<ProtectedVmOpen>();
  let probe: () => Record<string, unknown> = () => ({});
  const guest = fakeProtectedGuest({ sessionId: "ses_first", checkpoint, onStop: () => { events.push("stop first"); },
    active: () => probe(),
    beforeTerminal: async () => { waiting.resolve(); await finish.promise; } });
  const runtime = new ProtectedDocumentRuntime({ config, approvals, documents,
    getGuestBundle: async () => ({ directory: root, emptyDirectory: root, measurements, currentBinding: async () => measurements }),
    openEngine: async input => {
      if (!events.length) { events.push("start first"); owner.resolve(input); return guest.engine; }
      events.push("start second");
      return fakeProtectedGuest({ sessionId: "ses_second", checkpoint }).engine;
    } });
  try {
    await writeRuntimeOpencodeConfig(config, GLOBAL_PROVIDERS_ID, () => nativeRow({ provider: { fixture: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:47831/v1" }, models: { fixture: {} } } } }));
    const prepare = async (workspace: typeof first) => {
      await mkdir(workspace.path);
      await writeFile(join(workspace.path, "selected.txt"), `SYNTHETIC-${workspace.id}`);
      const [source] = await documents.prepare(workspace, ["selected.txt"]);
      for (let i = 0; i < 200 && (await documents.list(workspace))[0]?.status !== "readable"; i++) await Bun.sleep(10);
      return { workspaceId: workspace.id, providerId: "fixture", modelId: "fixture", sources: [{ id: source.id, hash: source.hash }] };
    };
    const input = await prepare(first), next = scenario === "same client" ? input : await prepare(other);
    const { session } = await runtime.open(input, AbortSignal.timeout(3000));
    if (scenario === "fresh session") {
      await runtime.open(next, AbortSignal.timeout(3000));
      expect(events).toEqual(["start first", "start second"]);
      return;
    }
    const turn = runtime.submitQueued({ workspaceId: first.id, sessionId: session.id, id: "0f1d6a51-8d0e-4d4c-9d2b-3b1f6a0c2e11",
      execution: { kind: "prompt", text: "Selected synthetic evidence only", model: { providerID: "fixture", id: "fixture" } } });
    await Promise.race([waiting.promise, turn]);
    if (scenario !== "running turn") {
      finish.resolve();
      expect(await turn).toMatchObject({ outcome: "succeeded" });
      guest.emit({ id: "evt_idle", type: "session.idle", location: { directory: GUEST_DIRECTORY }, data: { sessionID: session.id } });
      // Wait until the entire checkpoint and its history can be verified independently.
      const store = new ProtectedSessionStore(join(runtimeStorageDir(config), "protected-document-sessions"));
      let saved = await store.read(first.id, session.id);
      for (let i = 0; !saved && i < 200; i++) { await Bun.sleep(5); saved = await store.read(first.id, session.id); }
      expect(saved?.messages).toEqual(guest.history);
    }
    if (scenario === "newer activity") {
      const callback = await owner.promise;
      await callback.handleTool({ name: "lawoss_documents_list", arguments: {}, sessionId: session.id }, AbortSignal.timeout(3000));
    }
    if (scenario === "busy guest") probe = () => ({ [session.id]: { type: "busy" } });
    if (scenario === "probe failure") probe = () => { throw new Error("Status unavailable"); };
    if (scenario === "cancelled probe") {
      const controller = new AbortController(), reason = new Error("Cancel the new project");
      probe = () => { controller.abort(reason); return {}; };
      await expect(runtime.open(next, controller.signal)).rejects.toBe(reason);
      expect(events).toEqual(["start first"]);
      probe = () => ({});
    }
    await runtime.open(next, AbortSignal.timeout(3000));
    const retired = scenario === "different client" || scenario === "cancelled probe";
    expect(events).toEqual(retired ? ["start first", "stop first", "start second"] : ["start first", "start second"]);
    finish.resolve();
    expect(await turn).toMatchObject({ outcome: "succeeded" });
    const read = (suffix: string) => runtime.proxy({ workspaceId: first.id, sessionId: session.id, request: new Request(`http://host/session/${session.id}/${suffix}`) });
    inspections = 0;
    expect(await (await read("protected-transport")).json()).toMatchObject({ runtimeState: retired ? "captured" : "ready" });
    if (retired) expect(inspections).toBe(1);
    expect(await (await read("message?order=asc")).json()).toMatchObject({ data: guest.history });
    if (retired) {
      expect(inspections).toBe(2);
      await writeFile(join(first.path, "selected.txt"), "Modified after snapshot");
      await expect(read("message?order=asc")).rejects.toMatchObject({ code: "document_stale" });
    }
    expect(events.filter(event => event.startsWith("start"))).toHaveLength(2);
  } finally {
    probe = () => ({}); finish.resolve(); await runtime.close(); approvals.dispose(); await documents.stop(); preparation.stop(); ocr.stop();
    await closeOrgPolicyRuntime(config); await rm(root, { recursive: true, force: true });
  }
});

test.each(["session", "message"])("a third operation drains the held %s body naturally before idle eviction without disturbing busy workers", async readKind => {
  const { config, root } = await syntheticHostConfig();
  const workspace = { id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local" as const }; config.workspaces = [workspace];
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr), documents = new LawossDocuments(config, preparation);
  const approvals = new ApprovalService({ mode: "auto", timeoutMs: 1000 }, async () => "allow");
  const measurements = { engineSha256: "a".repeat(64), runtimeManifestSha256: "b".repeat(64), pluginSha256: "c".repeat(64), configSha256: "d".repeat(64), launcherSha256: "e".repeat(64) };
  const database = new Database(join(root, "protocol-only.sqlite")); database.exec("CREATE TABLE protocol_fixture(id TEXT)"); database.close();
  const checkpoint = await readFile(join(root, "protocol-only.sqlite"));
  let starts = 0, active = 0, maximum = 0;
  const busy = new Set<string>(), stopped: string[] = [], captured: string[] = [], aborted: string[] = [];
  const guests = new Map<string, ProtectedVmOpen>();
  let statusReads = 0;
  let metadata: ((request: Request) => Promise<Response>) | undefined;
  const distinctAccept = "application/json;profile=custom";
  let heldPath = "", releaseRead: () => void = () => {}, readAborted = false;
  const reading = Promise.withResolvers<string | null>();
  const terminals = new Map<string, () => void>(), fakes = new Map<string, ReturnType<typeof fakeProtectedGuest>>();
  const runtime = new ProtectedDocumentRuntime({ config, approvals, documents,
    getGuestBundle: async () => ({ directory: root, emptyDirectory: root, measurements, currentBinding: async () => measurements }),
    // A protocol-only worker measures host capacity; native VM memory is a separate acceptance gate.
    openEngine: async input => {
      const id = `ses_capacity${++starts}`; active++; maximum = Math.max(maximum, active);
      guests.set(id, input);
      const fake = fakeProtectedGuest({ sessionId: id, title: `Actual ${id}`, checkpoint: { bytes: checkpoint, sha256: createHash("sha256").update(checkpoint).digest("hex") },
        active: () => busy.has(id) ? { [id]: { type: "busy" } } : {}, onStop: () => { stopped.push(id); active--; },
        // Each accepted turn stays running until the test releases its guest wait barrier.
        beforeTerminal: () => new Promise<void>(resolve => { terminals.set(id, resolve); }),
        intercept: (request, path) => {
          if (path === "/api/session/active") statusReads++;
          if (metadata && request.method === "GET" && path === `/api/session/${id}`) return metadata(request);
          if (path === "/_protected/checkpoint") captured.push(id);
          if (path.endsWith("/interrupt")) aborted.push(id);
          if (request.method !== "GET" || path !== heldPath) return undefined;
          if (readKind === "session" && request.headers.get("accept") === distinctAccept)
            return Response.json({ data: guestSession(id, "Distinct representation") });
          const json = JSON.stringify(readKind === "message" ? { data: [], cursor: {} } : { data: guestSession(id, `Actual ${id}`) });
          return new Response(new ReadableStream<Uint8Array>({ start(controller) {
            let done = false;
            const abort = () => { if (!done) { done = true; readAborted = true; controller.error(request.signal.reason); } };
            request.signal.addEventListener("abort", abort, { once: true });
            releaseRead = () => { if (!done) { done = true; request.signal.removeEventListener("abort", abort); controller.enqueue(new TextEncoder().encode(json.slice(1))); controller.close(); } heldPath = ""; };
            controller.enqueue(new TextEncoder().encode(json.slice(0, 1)));
            reading.resolve(request.headers.get("accept"));
            if (request.signal.aborted) abort();
          } }), { headers: { "content-type": "application/json" } });
        } });
      fakes.set(id, fake);
      return fake.engine;
    } });
  try {
    await writeRuntimeOpencodeConfig(config, GLOBAL_PROVIDERS_ID, () => nativeRow({ provider: { fixture: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:47831/v1" }, models: { fixture: {} } } } }));
    await writeFile(join(root, "selected.txt"), "SYNTHETIC-CAPACITY-SOURCE"); const [source] = await documents.prepare(workspace, ["selected.txt"]);
    for (let i = 0; i < 200; i++) { if ((await documents.list(workspace))[0]?.status === "readable") break; await Bun.sleep(10); }
    const input = { workspaceId: workspace.id, providerId: "fixture", modelId: "fixture", sources: [{ id: source.id, hash: source.hash }] };
    const first = await runtime.open(input, AbortSignal.timeout(3000)), second = await runtime.open(input, AbortSignal.timeout(3000));
    if (readKind === "session") {
      const { id, location } = first.session, url = `http://host/api/session/${id}`;
      const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
      const proxy = (request: Request) => runtime.proxy({ workspaceId: workspace.id, sessionId: id, request });
      let reads = 0;
      metadata = async request => {
        const title = `Snapshot ${++reads}`;
        started.resolve();
        if (reads === 1) await finish.promise;
        request.signal.throwIfAborted();
        return Response.json({ data: guestSession(id, title) });
      };
      const caller = new AbortController();
      const firstRead = proxy(new Request(url, { signal: caller.signal, headers: { accept: "*/*" } }));
      void firstRead.catch(() => {});
      try {
        await Promise.race([started.promise, firstRead]);
        // Each SDK read supplies its cancellation signal after the asynchronous
        // location checks. Keep the guest held until all four have reached it.
        const followers = [undefined, "application/json", "*/*", undefined].map(accept => {
          const admitted = Promise.withResolvers<void>();
          const response = proxy(new class extends Request {
            override get signal() { admitted.resolve(); return super.signal; }
          }(url, accept ? { headers: { accept } } : {}));
          return { response, ready: Promise.race([admitted.promise, response]) };
        });
        await Promise.all(followers.map(reader => reader.ready));
        await expect(proxy(new Request(url + "?directory=" + encodeURIComponent(join(root, "unrelated")))))
          .rejects.toMatchObject({ code: "protected_source_scope" });
        expect(reads).toBe(1);
        caller.abort(new Error("First SDK reader left"));
        await expect(firstRead).rejects.toBe(caller.signal.reason);
        const observing = new AbortController(), events = runtime.events(workspace.id, observing.signal).body!.getReader();
        try {
          fakes.get(id)!.emit({ id: "evt_renamed", type: "session.renamed", data: { sessionID: id, title: "Snapshot 2" } });
          expect(new TextDecoder().decode((await events.read()).value)).toContain("evt_renamed");
          // A consumer of the published rename must see a new guest read
          // while older subscribers still own their in-flight snapshot.
          expect(await (await proxy(new Request(url, { signal: AbortSignal.timeout(1000) }))).json())
            .toEqual({ data: { ...guestSession(id, "Snapshot 2"), location } });
        } finally { observing.abort(); await events.cancel(); events.releaseLock(); }
        finish.resolve();
        const responses = await Promise.all(followers.map(reader => reader.response));
        expect(new Set(responses).size).toBe(4);
        for (const response of responses) expect(await response.json()).toEqual({ data: { ...guestSession(id, "Snapshot 1"), location } });
        expect(reads).toBe(2);
        expect(await (await proxy(new Request(url))).json()).toEqual({ data: { ...guestSession(id, "Snapshot 3"), location } });
        expect(reads).toBe(3);
      } finally { finish.resolve(); metadata = undefined; }
    }
    // Engine v2: an accepted queued turn keeps its worker busy until its own terminal receipt.
    const turns = [first.session, second.session].map((session, index) => runtime.submitQueued({ workspaceId: workspace.id, sessionId: session.id,
      id: ["0f1d6a51-8d0e-4d4c-9d2b-3b1f6a0c2e11", "6b8f1c0e-2a3d-4f5e-8a9b-1c2d3e4f5a6b"][index]!, execution: { kind: "prompt", text: "Selected synthetic evidence only", model: { providerID: "fixture", id: "fixture" } } }));
    for (const turn of turns) void turn.catch(() => {});
    for (let i = 0; i < 200 && terminals.size < 2; i++) await Bun.sleep(5);
    expect(terminals.size).toBe(2);
    if (readKind === "session") {
      const sessionID = first.session.id;
      const status = async () => (await runtime.workspaceStatus(workspace.id, new Request("http://host/api/session/active"), sessionID)).json();
      const observing = new AbortController(), events = runtime.events(workspace.id, observing.signal).body!.getReader();
      const emit = async (type: string, id: string) => {
        fakes.get(id)!.emit({ id: "evt_activity", type, data: { sessionID: id } });
        expect(new TextDecoder().decode((await events.read()).value)).toContain(type);
      };
      try {
        const before = statusReads;
        await emit("session.execution.started", second.session.id);
        expect(await status()).toEqual({ data: {} });
        expect(statusReads).toBe(before + 1);
        await emit("session.execution.started", sessionID);
        expect(await status()).toEqual({ data: { [sessionID]: { type: "running" } } });
        expect(statusReads).toBe(before + 1);
      } finally { observing.abort(); await events.cancel(); events.releaseLock(); }
    }
    busy.add(first.session.id); busy.add(second.session.id);
    await expect(runtime.open(input, AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "protected_runtime_capacity" });
    expect(starts).toBe(2); expect(stopped).toEqual([]); expect(aborted).toEqual([]);
    busy.delete(first.session.id);
    // A transient idle status alone cannot overtake the accepted prompt. Only
    // the owned engine's terminal event releases this host-side busy latch.
    await expect(runtime.open(input, AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "protected_runtime_capacity" });
    busy.add(first.session.id);
    terminals.get(first.session.id)!();
    expect(await turns[0]).toMatchObject({ outcome: "succeeded" });
    if (readKind === "session") {
      const before = statusReads;
      const current = await runtime.workspaceStatus(workspace.id, new Request("http://host/api/session/active"), first.session.id);
      expect(await current.json()).toEqual({ data: { [first.session.id]: { type: "busy" } } });
      expect(statusReads).toBe(before + 1);
    }
    const observing = new AbortController(), reader = runtime.events(workspace.id, observing.signal).body!.getReader();
    try {
      fakes.get(first.session.id)!.emit({ id: "evt_idle", type: "session.idle", location: { directory: "/tmp/home/protected-engine/workspace" }, data: { sessionID: first.session.id } });
      const observed = await reader.read();
      expect(new TextDecoder().decode(observed.value)).toContain(first.session.id);
    } finally { observing.abort(); await reader.cancel(); reader.releaseLock(); }
    // A delayed terminal event cannot override the fresh engine status.
    await expect(runtime.open(input, AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "protected_runtime_capacity" });
    expect(stopped).toEqual([]); expect(aborted).toEqual([]);
    busy.delete(first.session.id);
    heldPath = `/api/session/${first.session.id}${readKind === "message" ? "/message" : ""}`;
    const heldUrl = `http://host${heldPath.slice(4)}`;
    const read = runtime.proxy({ workspaceId: workspace.id, sessionId: first.session.id, request: new Request(heldUrl, { headers: { accept: "*/*" } }) }).then(response => response.json());
    void read.catch(() => {});
    expect(await reading.promise).toBe(readKind === "session" ? "application/json" : "*/*");
    if (readKind === "session") {
      // An explicit representation must not join the pending default read.
      const distinct = await runtime.proxy({ workspaceId: workspace.id, sessionId: first.session.id,
        request: new Request(heldUrl, { headers: { accept: distinctAccept }, signal: AbortSignal.timeout(1000) }) });
      expect(await distinct.json()).toMatchObject({ data: { id: first.session.id, title: "Distinct representation" } });
    }
    const waitForFrozen = (probe: Promise<unknown>) => {
      let done = false;
      const settled = probe.then(() => { done = true; return false; }, () => { done = true; return false; });
      const frozen = (async () => {
        const deadline = Date.now() + 1000;
        while (!done && Date.now() < deadline) {
          try { const response = await runtime.proxy({ workspaceId: workspace.id, sessionId: first.session.id, request: new Request(`http://host/session/${first.session.id}/protected-transport`) }); await response.body?.cancel(); }
          catch (error) { if (error && typeof error === "object" && "code" in error && error.code === "protected_session_busy") return true; }
          await Bun.sleep(1);
        }
        return false;
      })();
      return Promise.race([frozen, settled]);
    };
    const cancellation = new AbortController(), cancelledProbe = runtime.open(input, cancellation.signal);
    expect(await waitForFrozen(cancelledProbe)).toBe(true);
    const cancelled = new Error("Cancel only the new capacity request"); cancellation.abort(cancelled);
    await expect(cancelledProbe).rejects.toBe(cancelled);
    const resumed = await runtime.proxy({ workspaceId: workspace.id, sessionId: first.session.id, request: new Request(`http://host/session/${first.session.id}/protected-transport`) });
    expect(resumed.ok).toBe(true); await resumed.body?.cancel();
    expect(readAborted).toBe(false);
    const probing = runtime.open(input, AbortSignal.timeout(3000));
    expect(await waitForFrozen(probing)).toBe(true);
    expect(readAborted).toBe(false); expect(starts).toBe(2); expect(captured).toEqual([]); expect(stopped).toEqual([]); expect(aborted).toEqual([]);
    await expect(runtime.proxy({ workspaceId: workspace.id, sessionId: first.session.id, request: new Request(`http://host/session/${first.session.id}/prompt`, { method: "POST", body: "{}" }) })).rejects.toMatchObject({ code: "protected_session_busy" });
    // A capacity probe never denies an already owned guest callback. New
    // activity invalidates that attempt instead of manufacturing idle capacity.
    expect(await guests.get(first.session.id)!.handleTool({ name: "lawoss_documents_list", arguments: {}, sessionId: first.session.id }, new AbortController().signal)).toHaveProperty("documents");
    releaseRead();
    expect(await read).toEqual(readKind === "message" ? { data: [], cursor: {} } : { data: { ...guestSession(first.session.id, `Actual ${first.session.id}`), location: { directory: first.session.location.directory } } });
    await expect(probing).rejects.toMatchObject({ code: "protected_runtime_capacity" });
    expect(readAborted).toBe(false); expect(stopped).toEqual([]); expect(aborted).toEqual([]);
    const third = await runtime.open(input, AbortSignal.timeout(3000));
    expect(third.session.id).toBe("ses_capacity3"); expect(maximum).toBe(2); expect(active).toBe(2);
    expect(stopped).toEqual([first.session.id]); expect(captured).toEqual([first.session.id]); expect(aborted).toEqual([first.session.id]);
    const historical = await runtime.proxy({ workspaceId: workspace.id, sessionId: first.session.id, request: new Request(`http://host/session/${first.session.id}`) });
    expect(await historical.json()).toMatchObject({ data: { id: first.session.id, title: `Actual ${first.session.id}` } });
    expect(starts).toBe(3);
  } finally { releaseRead(); busy.clear(); for (const release of terminals.values()) release(); await runtime.close(); approvals.dispose(); await documents.stop(); preparation.stop(); ocr.stop(); await closeOrgPolicyRuntime(config); await rm(root, { recursive: true, force: true }); }
});
