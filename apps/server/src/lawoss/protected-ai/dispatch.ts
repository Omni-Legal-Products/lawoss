import { realpath } from "node:fs/promises";
import { z } from "zod";
import type { OpenCodeClient } from "@opencode/client";
import type { ServerConfig } from "../../types.js";
import { activeProtectedRuntime, isProtectedSessionId, type ProtectedDocumentRuntime, type ProtectedStatusScopes } from "./runtime.js";
export type { ProtectedStatusScopes } from "./runtime.js";

const owners = new WeakMap<ServerConfig, Set<ProtectedDocumentRuntime>>();
// Engine v2 envelopes: `session.list` `{data, cursor}`, `session.active` `{data}`.
const sessionsSchema = z.object({data: z.array(z.object({id: z.string()}).passthrough())}).passthrough();
const statusesSchema = z.object({data: z.record(z.string(), z.unknown())}).passthrough();
const sessionEnvelope = z.object({data: z.object({id: z.string(), location: z.object({directory: z.string()}).passthrough()}).passthrough()});

/** Several listeners can share a config; each session retains its creating owner. */
export function registerProtectedRuntime(config: ServerConfig, runtime: ProtectedDocumentRuntime): () => void {
  const current = owners.get(config) ?? new Set<ProtectedDocumentRuntime>();
  current.add(runtime); owners.set(config, current);
  return () => {current.delete(runtime); if (!current.size) owners.delete(config);};
}

function sessionOwner(config: ServerConfig, workspaceId: string, path: string) {
  const id = /^(?:\/api)?\/session\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(path)?.[1];
  const runtime = id ? protectedRuntimeForSession(config, workspaceId, id) : undefined;
  return runtime && id ? { runtime, id } : undefined;
}

/** Trusted host registry lookup; a session-shaped HTTP ID alone grants nothing. */
export function protectedRuntimeForSession(config: ServerConfig, workspaceId: string, sessionId: string): ProtectedDocumentRuntime | undefined {
  return activeProtectedRuntime(config, workspaceId, sessionId) ?? [...owners.get(config) ?? []].find(runtime => runtime.ownsSession(workspaceId, sessionId));
}

export async function protectedSessionResponse(config: ServerConfig, workspaceId: string, request: Request): Promise<Response | null> {
  const owner = sessionOwner(config, workspaceId, new URL(request.url).pathname);
  return owner ? owner.runtime.proxy({workspaceId, sessionId: owner.id, request}) : null;
}

/** Multiplex complete real SSE frames, never interleave arbitrary byte chunks. */
function mergeEvents(responses: Response[], signal: AbortSignal): Response {
  const readers = responses.map(response => response.body?.getReader()).filter(reader => reader !== undefined);
  let closed = false;
  const closeReaders = async () => {await Promise.allSettled(readers.map(reader => reader.cancel()));};
  const body = new ReadableStream<Uint8Array>({start(controller) {
    const abort = () => {if (!closed) {closed = true; controller.close();} void closeReaders();};
    signal.addEventListener("abort", abort, {once: true});
    if (signal.aborted) {abort(); return;}
    void Promise.race(readers.map(async reader => {
      const decoder = new TextDecoder("utf-8", {fatal: true}); let buffered = "";
      while (!closed) {
        const result = await reader.read(); if (result.done) return;
        buffered += decoder.decode(result.value, {stream: true});
        if (Buffer.byteLength(buffered) > 4 * 1024 * 1024) throw new Error("Engine event frame exceeds its bound.");
        for (;;) {
          const boundary = /\r?\n\r?\n/.exec(buffered); if (!boundary) break;
          const end = boundary.index + boundary[0].length, bytes = new TextEncoder().encode(buffered.slice(0, end)); buffered = buffered.slice(end);
          if ((controller.desiredSize ?? 0) < bytes.byteLength) throw new Error("Engine event consumer exceeded its bound.");
          controller.enqueue(bytes);
        }
      }
    })).then(() => {if (!closed) {closed = true; controller.close();}}, () => {if (!closed) {closed = true; controller.error(new Error("Engine event transport ended."));}})
      .finally(() => {signal.removeEventListener("abort", abort); void closeReaders();});
  }, cancel() {closed = true; return closeReaders();}}, {highWaterMark: 4 * 1024 * 1024, size: chunk => chunk?.byteLength ?? 0});
  const headers = new Headers(responses[0]?.headers);
  for (const name of ["content-length", "content-encoding", "transfer-encoding"]) headers.delete(name);
  headers.set("content-type", "text/event-stream");
  return new Response(body, {headers, status: responses[0]?.status ?? 200});
}

export type EngineEventSource = "ordinary" | OpenCodeClient;

/** Adapt the shared SDK subscription to the existing bounded SSE multiplexer.
 * Cancelling a window releases its subscription, never another window's. */
function sharedEventResponse(client: OpenCodeClient, signal: AbortSignal) {
  const events = client.event.subscribe({ signal })[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      const item = await events.next();
      if (item.done) controller.close();
      else controller.enqueue(encoder.encode(`data: ${JSON.stringify(item.value)}\n\n`));
    },
    async cancel() { await events.return?.(); },
  }), { headers: { "content-type": "text/event-stream" } });
}

/** Add actual confined sessions to the existing SDK read model without granting
 * ordinary engine execution any of the confined transport's capabilities. */
export function protectedEngineFetch(config: ServerConfig, workspaceId: string, fallback: typeof fetch, eventSource?: EngineEventSource,
    sessionListRoot?: string, statusScopes?: ProtectedStatusScopes): typeof fetch {
  return Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    const direct = await protectedSessionResponse(config, workspaceId, request);
    if (direct) return direct;
    const runtimes = [...owners.get(config) ?? []];
    if (request.method !== "GET") return fallback(request);
    const path = new URL(request.url).pathname.replace(/^\/api(?=\/)/, "");
    const source = path === "/event" ? eventSource : undefined;
    if (source === "ordinary") return fallback(request);
    const response = source ? sharedEventResponse(source, request.signal) : await fallback(request);
    if (!runtimes.length || !response.ok) return response;
    if (path === "/event") return mergeEvents([response, ...runtimes.map(runtime => runtime.events(workspaceId, request.signal))], request.signal);
    if (path === "/session/active") {
      let current: z.infer<typeof statusesSchema>;
      try {current = statusesSchema.parse(await response.json());}
      catch {request.signal.throwIfAborted(); return Response.json({code: "opencode_invalid_response", message: "The ordinary engine returned invalid session statuses."}, {status: 502});}
      for (const id of Object.keys(current.data)) if (isProtectedSessionId(config, id)) delete current.data[id];
      // A protected status that cannot be read now (a stale captured history, a stopping
      // worker) is omitted; it never hides the ordinary chats of this client.
      for (const runtime of runtimes) {
        try {
          const status = await runtime.workspaceStatus(workspaceId, request, undefined, statusScopes);
          Object.assign(current.data, statusesSchema.parse(await status.json()).data);
        }
        catch {request.signal.throwIfAborted();}
      }
      request.signal.throwIfAborted();
      return Response.json(current);
    }
    if (path === "/session") {
      if (!runtimes.some(runtime => runtime.sessionIds(workspaceId).length)) return response;
      let current: z.infer<typeof sessionsSchema>;
      try {current = sessionsSchema.parse(await response.json());}
      catch {return Response.json({code: "opencode_invalid_response", message: "The ordinary engine returned an invalid session list."}, {status: 502});}
      const query = new URL(request.url).searchParams;
      // Protected chats join the first page only: a cursor continues the ordinary engine's own list.
      if (query.has("cursor")) return Response.json(current);
      const search = query.get("search")?.trim().toLocaleLowerCase();
      // Engine v2 matches `directory` exactly; a protected chat lives in its case directory.
      const directory = query.get("directory");
      const physical = directory ? await realpath(directory).catch(() => directory) : undefined;
      const merged = new Map(current.data.map(session => [session.id, session]));
      for (const runtime of runtimes) for (const id of runtime.sessionIds(workspaceId)) {
        request.signal.throwIfAborted();
        // A live guest is bound to a single canonical case directory. In the
        // workspace route only, the second list excludes exact root matches.
        // Captured history always resolves its current mapping through proxy().
        const live = runtime.liveSessionDirectory(workspaceId, id);
        if (live && (physical ? live !== physical : live === sessionListRoot)) continue;
        try {
          const target = new URL(`/session/${id}`, request.url);
          const session = await runtime.proxy({workspaceId, sessionId: id, request: new Request(target, {signal: request.signal})});
          if (!session.ok) {await session.body?.cancel(); continue;}
          const actual = sessionEnvelope.parse(await session.json()).data;
          request.signal.throwIfAborted();
          if (search && !(typeof actual.title === "string" && actual.title.toLocaleLowerCase().includes(search))) continue;
          const location = actual.location.directory;
          if (physical && await realpath(location).catch(() => location) !== physical) continue;
          merged.set(actual.id, actual);
        } catch {request.signal.throwIfAborted();}
      }
      return Response.json({...current, data: [...merged.values()]});
    }
    return response;
  }, {preconnect: fallback.preconnect});
}
