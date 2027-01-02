import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { startServer } from "../server.js";
import type { serve } from "../serve-node.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(next => { resolve = next; });
  return { promise, resolve };
}

async function observed(predicate: () => boolean) {
  const deadline = Date.now() + 1_000;
  while (!predicate() && Date.now() < deadline) await delay(10);
  return predicate();
}

export const proxyCancellationCases = ["idle disconnect", "before headers", "before metadata headers", "success and persistence"] as const;
export type ProxyCancellationCase = typeof proxyCancellationCases[number];

// Only the engine protocol is a fixture. Authentication, directory resolution,
// proxy, HTTP adapter, filesystem writes and server lifetime are production code.
export async function verifyProxyCancellation(start: typeof startServer, scenario: ProxyCancellationCase) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "proxy-cancellation-")));
  const path = join(root, "Matter Č");
  await mkdir(path);
  const streams = new Map<string, ServerResponse>();
  const closed = new Set<string>();
  const arrived = deferred();
  const protocolErrors: string[] = [];
  const prompts: unknown[] = [];
  // Engine v2 (/api/*): the proxy names the location in `location[directory]` and forwards
  // the process-wide event stream without query, so the fixture names streams in arrival order.
  let nextStream = "";
  const sessionInfo = { id: "synthetic", projectID: "fixture", location: { directory: path }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 1 } };
  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    if (request.headers.authorization !== "Basic Zml4dHVyZTpzZWNyZXQ=") protocolErrors.push("engine authentication");
    const location = url.searchParams.get("location[directory]");
    if (location !== null && location !== path) protocolErrors.push("current directory");
    if (request.headers["x-legalwork-host-token"] || request.headers["x-legalwork-client-id"]) protocolErrors.push("client credential leak");
    if (url.pathname === "/api/event") {
      const id = nextStream;
      streams.set(id, response);
      response.once("close", () => { closed.add(id); });
      if (id === "before") { arrived.resolve(); return; }
      response.writeHead(200, { "Content-Type": "text/event-stream", "X-Fixture": "kept" });
      response.write('data: {"type":"server.connected"}\n\n');
      // Deliberately idle: disconnect must not wait for another chunk/read.
      return;
    }
    if (scenario === "before metadata headers" && url.pathname === "/api/session/synthetic") {
      streams.set("metadata", response);
      response.once("close", () => closed.add("metadata"));
      arrived.resolve();
      return;
    }
    if (url.pathname === "/api/session/synthetic") {
      // The proxy checks that a session belongs to the workspace before forwarding.
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: sessionInfo }));
      return;
    }
    if (url.pathname === "/api/rpc/legalwork.commands/cancel") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ output: { cancelled: false } }));
      return;
    }
    if (url.pathname === "/api/session/synthetic/interrupt") {
      // Engine v2: the server interrupts natively (interruptEngineSession); no client body is forwarded.
      for await (const chunk of request) void chunk;
      prompts.push("interrupt");
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ interrupted: true }));
      return;
    }
    if (url.pathname === "/api/info") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ version: "2.1.4-legalwork.lawoss-project-stop.1", pid: process.pid }));
      return;
    }
    response.writeHead(404).end();
  });
  const controllers: AbortController[] = [];
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  let server: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    assert.ok(address && typeof address !== "string");
    server = await start({
      host: "127.0.0.1", port: 0, token: "client", hostToken: "host",
      configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: ["*"],
      workspaces: [{ id: "stable", name: "Matter", path, preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${address.port}`, opencodeUsername: "fixture", opencodePassword: "secret", ...(scenario === "before metadata headers" ? { appFilesStorageKey: "synthetic-storage" } : {}) }],
      authorizedRoots: [path], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
    });
    const base = `http://127.0.0.1:${server.port}/workspace/stable`;
    const selected = `${base}/opencode`;
    const headers = { Authorization: "Bearer client", "x-legalwork-client-id": "fixture-client", "x-legalwork-host-token": "synthetic-not-host" };
    const denied = await fetch(`${selected}/event`);
    assert.equal(denied.status, 401); await denied.arrayBuffer();
    assert.equal(streams.size, 0, "unauthorized request must never reach engine");
    const escape = await fetch(`${selected}/event?location%5Bdirectory%5D=${encodeURIComponent(root)}`, { headers });
    assert.equal(escape.status, 403);
    assert.equal((await escape.json()).code, "workspace_location_mismatch");
    assert.equal(streams.size, 0, "out-of-workspace directory must never reach engine");
    const open = async (id: string) => {
      const controller = new AbortController(); controllers.push(controller);
      nextStream = id;
      const response = await fetch(`${selected}/event`, { headers, signal: controller.signal });
      assert.equal(response.status, 200);
      // Engine v2: the proxy projects native event frames; only the stream type is a contract here.
      assert.equal(response.headers.get("content-type"), "text/event-stream");
      const reader = response.body!.getReader(); readers.push(reader);
      assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: {"type":"server.connected"}\n\n');
      return { controller, reader };
    };
    if (scenario === "idle disconnect") {
      // Since v0.3.26 every window stream shares one engine subscription (engine-events.ts), so the
      // engine sees one connection however many windows are open. A window that leaves releases
      // only its own downstream; the shared upstream keeps serving the others.
      const first = await open("first"), survivor = await open("survivor");
      assert.deepEqual(protocolErrors, []);
      assert.deepEqual([...streams.keys()], ["first"], "windows must share one upstream engine subscription");
      first.controller.abort();
      await first.reader.read().catch(() => undefined);
      const sharedClosed = await observed(() => closed.has("first"));
      console.info(JSON.stringify({ scenario, upstreamOpened: streams.size, sharedUpstreamClosed: sharedClosed }));
      assert.equal(sharedClosed, false, "one window leaving must not close the shared upstream stream");
      // Engine v2: the server relays only events its project may see; unscoped server events are public.
      streams.get("first")!.write('data: {"type":"server.heartbeat"}\n\n');
      assert.equal(new TextDecoder().decode((await survivor.reader.read()).value), 'data: {"type":"server.heartbeat"}\n\n');
    } else if (scenario === "before headers" || scenario === "before metadata headers") {
      const controller = new AbortController(); controllers.push(controller);
      nextStream = "before";
      const pending = fetch(`${selected}/${scenario === "before headers" ? "event" : "session/synthetic/message"}`, { headers, signal: controller.signal });
      const outcome = pending.then(() => "response", () => "aborted");
      await arrived.promise;
      assert.deepEqual(protocolErrors, []);
      controller.abort();
      assert.equal(await outcome, "aborted");
      if (scenario === "before headers") {
        // The event stream is the shared engine subscription (v0.3.26): the client's abort settles
        // its own request at once, and the subscription stays for the server and other windows.
        assert.equal(await observed(() => closed.has("before")), false, "client abort must not close the shared engine subscription");
      } else {
        assert.equal(await observed(() => closed.has("metadata")), true, "client abort before engine headers must close the upstream request");
      }
    } else {
      const stream = await open("success");
      streams.get("success")!.end('data: {"type":"server.heartbeat"}\n\n');
      assert.equal(new TextDecoder().decode((await stream.reader.read()).value), 'data: {"type":"server.heartbeat"}\n\n');
      assert.equal((await stream.reader.read()).done, true);
      const prompt = { reason: "Synthetic accepted abort" };
      const accepted = await fetch(`${selected}/session/synthetic/interrupt`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(prompt) });
      assert.equal(accepted.ok, true); await accepted.arrayBuffer();
      assert.deepEqual(prompts, ["interrupt"]);
      const save = await fetch(`${base}/files/content`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ path: "result.txt", content: "Persisted synthetic output" }) });
      assert.equal(save.status, 200); await save.arrayBuffer();
      assert.equal(await readFile(join(path, "result.txt"), "utf8"), "Persisted synthetic output");
      const reread = await fetch(`${base}/files/content?path=result.txt`, { headers });
      assert.equal(reread.status, 200);
      assert.equal((await reread.json()).content, "Persisted synthetic output");
    }
    const health = await fetch(`${selected}/info`, { headers });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { version: "2.1.4-legalwork.lawoss-project-stop.1", pid: process.pid });
    assert.deepEqual(protocolErrors, []);
  } finally {
    for (const controller of controllers) controller.abort();
    for (const reader of readers) { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    // Force-close only fixture-owned responses, including the intentional RED leak.
    for (const response of streams.values()) response.destroy();
    const upstreamClosed = new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
    upstream.closeAllConnections();
    await server?.stop();
    await upstreamClosed;
    assert.equal(upstream.listening, false);
    const allClosed = await observed(() => closed.size === streams.size);
    await rm(root, { recursive: true });
    assert.equal(allClosed, true, "all fixture upstream responses must close during cleanup");
  }
}

export const adapterCancellationCases = ["idle body", "late response", "cancel rejection", "normal completion", "read error before chunk", "read error after chunk"] as const;
export type AdapterCancellationCase = typeof adapterCancellationCases[number];

export async function verifyAdapterCancellation(start: typeof serve, scenario: AdapterCancellationCase) {
  const ready = deferred(), cancelled = deferred();
  let body: ReadableStream<Uint8Array> | undefined;
  let incoming: Request | undefined;
  let cancelCalls = 0;
  const primary = new Error("synthetic primary read failure");
  const cleanupFailure = new Error("synthetic cancellation failure");
  const errors: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  let producer: ReadableStreamDefaultController<Uint8Array> | undefined;
  let server: Awaited<ReturnType<typeof start>> | undefined;
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    server = await start({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === "/health") return Response.json({ ok: true });
        incoming = request;
        ready.resolve();
        if (scenario === "late response") {
          await new Promise<void>(resolve => request.signal.addEventListener("abort", () => resolve(), { once: true }));
        }
        let reads = 0;
        body = new ReadableStream<Uint8Array>({
          start(controller) { producer = controller; },
          pull(controller) {
            if (scenario === "read error before chunk" || (scenario === "read error after chunk" && reads > 0)) {
              controller.error(primary); return;
            }
            if (reads++ === 0) controller.enqueue(new TextEncoder().encode("first"));
            if (scenario === "normal completion") controller.close();
          },
          cancel() {
            cancelCalls++; cancelled.resolve();
            if (scenario === "cancel rejection") throw cleanupFailure;
          },
        });
        return new Response(body, { headers: { "X-Fixture": "kept" } });
      },
    });
    const pending = fetch(`http://127.0.0.1:${server.port}/stream`, { signal: controller.signal });
    const outcome = pending.catch(() => undefined);
    await ready.promise;
    if (scenario === "late response") {
      controller.abort(); await outcome;
      assert.equal(await observed(() => cancelCalls === 1), true, "body returned after disconnect must be cancelled");
    } else {
      const response = await outcome;
      assert.ok(response);
      assert.equal(response.headers.get("x-fixture"), "kept");
      if (scenario.startsWith("read error")) {
        await assert.rejects(response.text(), Error, "a body cut off by a failed source must not look complete");
        assert.equal(await observed(() => errors.some(args => args.includes(primary))), true, "cleanup must preserve the primary body-read error");
        assert.equal(errors.some(args => args.includes(cleanupFailure)), false);
      } else {
        reader = response.body!.getReader();
        assert.equal(new TextDecoder().decode((await reader.read()).value), "first");
        if (scenario === "normal completion") {
          assert.equal((await reader.read()).done, true);
          assert.equal(cancelCalls, 0);
          assert.equal(incoming?.signal.aborted, false);
        } else {
          controller.abort(); await reader.read().catch(() => undefined);
          assert.equal(await observed(() => cancelCalls === 1), true, "idle reader must be cancelled on downstream disconnect");
          await cancelled.promise;
          assert.equal(errors.length, 0, "cancel rejection must not become an unhandled error");
        }
      }
    }
    assert.equal(await observed(() => body?.locked === false), true, "response reader must release its lock");
    const health = await fetch(`http://127.0.0.1:${server.port}/health`);
    assert.deepEqual(await health.json(), { ok: true });
  } finally {
    try {
      controller.abort();
      await reader?.cancel().catch(() => undefined); reader?.releaseLock();
      // Release the unchanged adapter's pending read in intentional RED runs.
      if (body?.locked) { try { producer?.close(); } catch { /* already errored/closed */ } }
      await server?.stop();
    } finally {
      console.error = originalError;
    }
  }
}

export const adapterLoggerIsolationCases = ["startup rejection", "stop rejection"] as const;

export async function verifyAdapterLoggerIsolation(start: typeof serve, scenario: typeof adapterLoggerIsolationCases[number]) {
  const originalError = console.error;
  let failure: unknown = new Error("synthetic stop failure after real listener close");
  let ownedServer: Awaited<ReturnType<typeof start>> | undefined;
  let stopped = false;
  try {
    await assert.rejects(() => verifyAdapterCancellation(async options => {
      if (scenario === "startup rejection") {
        try {
          ownedServer = await start({ ...options, port: -1 });
        } catch (error) {
          failure = error;
          throw error;
        }
        throw new Error("invalid port unexpectedly started a listener");
      }
      ownedServer = await start(options);
      const server = ownedServer;
      return {
        ...server,
        async stop() {
          await server.stop();
          stopped = true;
          throw failure;
        },
      };
    }, "normal completion"), error => error === failure);
    if (scenario === "stop rejection") {
      assert.equal(stopped, true, "real listener must stop before the synthetic cleanup rejection");
      assert.ok(ownedServer);
      const replacement = await start({ hostname: "127.0.0.1", port: ownedServer.port, fetch: () => Response.json({ ok: true }) });
      try {
        assert.equal(replacement.port, ownedServer.port, "the stopped listener's port must be reusable");
      } finally {
        await replacement.stop();
      }
    }
    assert.equal(console.error, originalError, "fixture must restore the original global logger after setup or cleanup rejects");
  } finally {
    // A RED must not capture subsequent diagnostics for the rest of the suite.
    console.error = originalError;
    await ownedServer?.stop();
  }
}
