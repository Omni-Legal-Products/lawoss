import { randomUUID } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { z } from "zod";
import { VmSandbox, type SandboxRun, type SandboxResult, type SandboxRequestBroker } from "../../agent-sandbox/vm.js";
import { MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, type OutboundRequest, type OutboundResponse } from "../../agent-sandbox/network.js";

const ORIGIN = "http://protected-lawoss.invalid";
const CHUNK_BYTES = 32 * 1024;
const MAX_IN_FLIGHT = 12;
const MAX_WAITING = 64;
const TOOL_NAMES = ["lawoss_documents_list", "lawoss_documents_read", "lawoss_documents_export", "lawoss_documents_validate"] as const;
const idSchema = z.string().uuid();
const headersSchema = z.record(z.string().max(128), z.string().max(8192)).refine((headers) => Object.keys(headers).length <= 64);
const chunkSchema = z.string().max(Math.ceil(CHUNK_BYTES / 3) * 4).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
const completeJsonSchema = z.object({
  status: z.literal(200), bytes: z.number().int().positive().max(CHUNK_BYTES), data: chunkSchema,
  headers: z.object({
    "content-type": z.string().max(8192).regex(/^application\/json(?:\s*;|$)/i),
    "cache-control": z.string().max(8192).optional(),
  }).strict(),
}).strict();
const resultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("head"), id: idSchema, status: z.number().int().min(200).max(599), headers: headersSchema }).strict(),
  z.object({ kind: z.literal("chunk"), id: idSchema, data: chunkSchema }).strict(),
  z.object({ kind: z.literal("end"), id: idSchema, complete: completeJsonSchema.optional() }).strict(),
  z.object({ kind: z.literal("error"), id: idSchema, message: z.string().max(1024) }).strict(),
  z.object({ kind: z.literal("retired"), id: idSchema }).strict(),
]);
const toolSchema = z.object({ name: z.enum(TOOL_NAMES), arguments: z.unknown().optional(), sessionId: z.string().min(1).max(256).optional() }).strict();
export type ProtectedVmToolCall = z.infer<typeof toolSchema>;
export type ProtectedVmBroker = SandboxRequestBroker;
export type ProtectedVmSandbox = { run(input: SandboxRun): Promise<SandboxResult> };
type StartupClock = { now(): number; schedule(callback: () => void, delay: number): () => void };
const startupClock: StartupClock = {
  now: () => performance.now(),
  schedule(callback, delay) { const timer = setTimeout(callback, delay); return () => clearTimeout(timer); },
};
export type ProtectedVmOpen = {
  bundleDirectory: string;
  emptyDirectory: string;
  signal: AbortSignal;
  handleOutbound: (request: OutboundRequest, signal: AbortSignal) => Promise<OutboundResponse>;
  handleTool: (request: ProtectedVmToolCall, signal: AbortSignal) => Promise<unknown>;
};
type Command = { kind: "request"; id: string; method: string; path: string; headers: Record<string, string>; bodyBase64: string; completeJson?: true } | { kind: "cancel"; id: string };
type Pending = {
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  body?: ReadableStreamDefaultController<Uint8Array>;
  resume?: () => void;
  bytes: number;
  head: boolean;
  checkpoint: boolean;
  completeJson: boolean;
  signal: AbortSignal;
  abort: () => void;
};
type Admission = { signal: AbortSignal; resolve: () => void; reject: (error: Error) => void; abort: () => void };

function failure(error: unknown): Error { return error instanceof Error ? error : new Error("Protected VM request failed."); }
function jsonResponse(value: unknown): OutboundResponse {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_RESPONSE_BYTES) throw new Error("Protected capability response is too large.");
  return { status: 200, headers: { "content-type": "application/json" }, bodyBase64: bytes.toString("base64") };
}
function parsedBody(request: OutboundRequest): unknown {
  if (request.bodyBytes > MAX_REQUEST_BYTES) throw new Error("Protected capability body is too large.");
  return JSON.parse(Buffer.from(request.bodyBase64, "base64").toString("utf8"));
}
function enginePath(request: Request): string {
  const url = new URL(request.url);
  if (url.pathname === "/_protected/checkpoint") {
    if (request.method !== "GET" || url.search || url.hash) throw new Error("Unsupported protected checkpoint route.");
    return url.pathname;
  }
  // Session-only bridge onto engine v2: no provider/auth/config/plugin/RPC mutation,
  // filesystem, PTY, shell or arbitrary proxy endpoint. Reads are session scoped or
  // instance-free; writes are the fixed session lifecycle the host runtime drives.
  const session = String.raw`/api/session/ses_[A-Za-z0-9]{1,128}`;
  const reads = new RegExp(String.raw`^(?:/api/event|/api/session/active|${session}(?:/(?:message(?:/msg_[A-Za-z0-9]{1,128})?|context|inbox))?)$`);
  const writes = new RegExp(String.raw`^(?:/api/session|${session}/(?:prompt|interrupt|model)|/api/experimental/session/ses_[A-Za-z0-9]{1,128}/wait)$`);
  if (!(request.method === "GET" ? reads : request.method === "POST" ? writes : /^$/).test(url.pathname) ||
      /%2f|%5c|%2e/i.test(url.pathname) || url.pathname.split("/").some((part) => part === "." || part === "..") ||
      (url.pathname.endsWith("/interrupt") && url.search)) throw new Error("Unsupported protected engine route.");
  if (url.search.length > 8192) throw new Error("Protected engine query is too large.");
  return url.pathname + url.search;
}

/** One bounded, NIC-free worker. Its private broker is not a public transport grant.
 * No host engine fallback exists, including missing assets, revocation and startup failure. */
export class ProtectedVmEngine {
  private readonly controller = new AbortController();
  private readonly pending = new Map<string, Pending>();
  // A public response can finish or be cancelled before the guest has cleaned
  // its task. Only the measured guest's retirement receipt frees that credit.
  private readonly leases = new Map<string, "active" | "terminal" | "cancelled">();
  private readonly admissions: Admission[] = [];
  private readonly fetching = new Set<Promise<Response>>();
  private reading = 0;
  private readonly commands: Command[] = [];
  private wake?: () => void;
  private polling = false;
  /** Closed readiness diagnostic: guest retries of the engine's typed plugin-activation 503. */
  private activationRetryCount?: number;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private readonly readiness: Promise<void>;
  private run: Promise<void> = Promise.resolve();
  private stopping?: Promise<void>;
  private ended?: Error;
  private readonly signal: AbortSignal;

  private constructor(private readonly input: ProtectedVmOpen, startupSignal: AbortSignal, private readonly confirmReady: () => void) {
    this.signal = AbortSignal.any([input.signal, startupSignal, this.controller.signal, AbortSignal.timeout(780_000)]);
    this.readiness = new Promise<void>((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject; });
    void this.readiness.catch(() => {});
    this.signal.addEventListener("abort", () => this.fail(failure(this.signal.reason)), { once: true });
  }

  static async open(input: ProtectedVmOpen, dependencies?: { createSandbox: (broker: ProtectedVmBroker) => ProtectedVmSandbox; startupClock?: StartupClock }): Promise<ProtectedVmEngine> {
    const clock = dependencies?.startupClock ?? startupClock, deadline = clock.now() + 240_000;
    const startup = new AbortController();
    const expire = () => startup.abort(new DOMException("Protected VM startup deadline exceeded.", "TimeoutError"));
    const cancelStartup = clock.schedule(expire, 240_000);
    const signal = AbortSignal.any([input.signal, startup.signal]);
    const checkStartup = () => { if (clock.now() >= deadline) expire(); signal.throwIfAborted(); };
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => { onAbort = () => reject(failure(signal.reason)); signal.addEventListener("abort", onAbort, { once: true }); });
    void cancelled.catch(() => {});
    let engine: ProtectedVmEngine | undefined;
    let confirmed = false;
    try {
      checkStartup();
      const scratch = await Promise.race([lstat(input.emptyDirectory), cancelled]);
      if (!scratch.isDirectory() || scratch.isSymbolicLink() || (await Promise.race([readdir(input.emptyDirectory), cancelled])).length) throw new Error("Protected workspace mount must be an empty owned directory.");
      checkStartup();
      engine = new ProtectedVmEngine(input, signal, () => { if (!confirmed) { checkStartup(); cancelStartup(); confirmed = true; } });
      const owned = engine;
      const broker: ProtectedVmBroker = (request, signal) => owned.broker(request, signal);
      const sandbox = dependencies?.createSandbox(broker) ?? new VmSandbox(undefined, "auto", { request: broker, maxRequests: 4096 });
      checkStartup();
      engine.run = sandbox.run({
        command: "exec /usr/local/bin/node /authorized/0/protected-engine.mjs",
        cwd: "/workspace", timeoutMs: 600_000, networkMode: "approve", signal: engine.signal,
        mounts: [{ source: input.emptyDirectory, target: "/workspace", writable: false },
          { source: input.bundleDirectory, target: "/authorized/0", writable: false }],
        authorizeNetwork: async () => false,
      }).then((result) => {
        const phase = /^Protected engine failed at (bundle|copy-executable|restore-checkpoint|start-engine|engine-health|engine-initialization|publish-ready|serve)$/m.exec(result.output)?.[1];
        const health = /^Protected engine health state (unobserved|http-refused|invalid-health|version-mismatch|accepted|unreachable)$/m.exec(result.output)?.[1];
        const initialization = /^Protected engine initialization state (unobserved|pending|provider-invalid|agent-invalid|tool-schema-invalid|http-refused|invalid-json|timeout|aborted|ready)$/m.exec(result.output)?.[1];
        // Closed categories only: which initialization request failed, how, and how often plugin activation was retried.
        const request = /^Protected engine initialization request (none|model|model-default|agent|tool-schema) (none|transport|plugin-activation|status-4xx|status-5xx|status-other|response-bound|invalid-json|deadline)$/m.exec(result.output);
        const retries = /^Protected engine initialization activation-retries ([0-9]{1,4})$/m.exec(result.output)?.[1];
        if (!owned.stopping) owned.fail(new Error(`Protected engine worker exited (${result.exitCode}, phase ${phase ?? "unknown"}, health ${health ?? "unknown"}, initialization ${initialization ?? "unknown"}, request ${request ? `${request[1]} ${request[2]}` : "unknown"}, activation-retries ${retries ?? "unknown"}).`));
      },
        (error: unknown) => { owned.fail(failure(error)); if (!owned.stopping) throw error; });
      void engine.run.catch(() => {});
      await engine.ready(); return engine;
    } catch (error) { await engine?.stop().catch(() => {}); throw error; }
    finally { cancelStartup(); signal.removeEventListener("abort", onAbort); }
  }

  ready(): Promise<void> { return this.readiness; }

  get activationRetries(): number | undefined { return this.activationRetryCount; }

  private fail(error: Error): void {
    if (this.ended) return;
    this.ended = error;
    this.readyReject(error);
    for (const [id, pending] of this.pending) this.release(id, pending, error);
    this.leases.clear();
    for (const admission of this.admissions.splice(0)) {
      admission.signal.removeEventListener("abort", admission.abort); admission.reject(error);
    }
    this.commands.length = 0;
    this.wake?.();
    this.controller.abort(error);
  }

  private release(id: string, pending: Pending, error?: Error, cancelled = false): void {
    this.pending.delete(id);
    if (this.leases.has(id)) this.leases.set(id, cancelled ? "cancelled" : "terminal");
    pending.signal.removeEventListener("abort", pending.abort);
    if (error) { pending.reject(error); pending.body?.error(error); }
    pending.resume?.();
  }

  private enqueue(command: Command): void {
    if (this.ended) return;
    if (this.commands.length >= 64) { this.fail(new Error("Protected engine command queue is full.")); return; }
    this.commands.push(command);
    this.wake?.();
  }

  private admit(signal: AbortSignal): Promise<void> {
    this.signal.throwIfAborted(); signal.throwIfAborted();
    if (!this.admissions.length && this.leases.size + this.reading < MAX_IN_FLIGHT) { this.reading++; return Promise.resolve(); }
    if (this.admissions.length >= MAX_WAITING) return Promise.reject(new Error("Protected engine admission queue is full."));
    return new Promise<void>((resolve, reject) => {
      const admission: Admission = { signal, resolve, reject, abort: () => {
        const index = this.admissions.indexOf(admission); if (index < 0) return;
        this.admissions.splice(index, 1); signal.removeEventListener("abort", admission.abort);
        reject(failure(signal.reason));
      } };
      this.admissions.push(admission); signal.addEventListener("abort", admission.abort, { once: true });
      if (signal.aborted) admission.abort();
    });
  }

  private admitWaiting(): void {
    while (!this.ended && this.admissions.length && this.leases.size + this.reading < MAX_IN_FLIGHT) {
      const admission = this.admissions.shift()!;
      admission.signal.removeEventListener("abort", admission.abort);
      if (admission.signal.aborted) { admission.reject(failure(admission.signal.reason)); continue; }
      this.reading++; admission.resolve();
    }
  }

  async fetch(request: Request): Promise<Response> {
    const work = this.dispatch(request); this.fetching.add(work);
    try { return await work; } finally { this.fetching.delete(work); }
  }

  private async dispatch(request: Request): Promise<Response> {
    this.signal.throwIfAborted(); request.signal.throwIfAborted();
    const path = enginePath(request);
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_REQUEST_BYTES) throw new Error("Protected engine request is too large.");
    await this.admit(request.signal);
    const chunks: Uint8Array[] = []; let size = 0;
    let reserved = true;
    try {
      this.signal.throwIfAborted(); request.signal.throwIfAborted();
      if (request.body) {
        const reader = request.body.getReader();
        const readingSignal = AbortSignal.any([request.signal, this.signal]);
        let cancelling: Promise<void> | undefined;
        const cancel = (reason: unknown) => cancelling ??= reader.cancel(reason).catch(() => {});
        const aborted = () => { void cancel(readingSignal.reason); };
        readingSignal.addEventListener("abort", aborted, { once: true });
        try {
          while (true) {
            readingSignal.throwIfAborted();
            const chunk = await reader.read();
            readingSignal.throwIfAborted();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > MAX_REQUEST_BYTES) throw new Error("Protected engine request is too large.");
            chunks.push(chunk.value);
          }
        } catch (error) { await cancel(error); throw error; }
        finally { readingSignal.removeEventListener("abort", aborted); reader.releaseLock(); }
      }
      this.signal.throwIfAborted(); request.signal.throwIfAborted();
      const headers: Record<string, string> = {};
      for (const name of ["content-type", "accept"]) { const value = request.headers.get(name); if (value) headers[name] = value; }
      const id = randomUUID();
      const completeJson = request.method === "GET" && path.startsWith("/api/session/");
      const response = new Promise<Response>((resolve, reject) => {
        const pending: Pending = { resolve, reject, bytes: 0, head: false, checkpoint: path === "/_protected/checkpoint", completeJson, signal: request.signal,
          abort: () => {
            if (!this.pending.has(id)) return;
            this.release(id, pending, failure(request.signal.reason), true);
            this.enqueue({ kind: "cancel", id });
          } };
        this.pending.set(id, pending);
        this.leases.set(id, "active"); this.reading--; reserved = false;
        request.signal.addEventListener("abort", pending.abort, { once: true });
        this.enqueue({ kind: "request", id, method: request.method, path, headers, bodyBase64: Buffer.concat(chunks).toString("base64"),
          ...(completeJson ? { completeJson: true } : {}) });
        if (request.signal.aborted) pending.abort();
      });
      return response;
    } finally { if (reserved) { this.reading--; this.admitWaiting(); } }
  }

  private async result(raw: unknown): Promise<OutboundResponse> {
    const result = resultSchema.parse(raw);
    if (result.kind === "retired") {
      if (!this.leases.has(result.id) || this.leases.get(result.id) === "active" || this.pending.has(result.id)) throw new Error("Invalid protected engine retirement identity.");
      this.leases.delete(result.id); this.admitWaiting(); return jsonResponse({ ok: true });
    }
    const pending = this.pending.get(result.id);
    // Cancelled issued work can still have bounded frames in flight.
    // Acknowledge without recreating a response or freeing its guest lease.
    if (!pending) {
      if (this.leases.get(result.id) === "cancelled") return jsonResponse({ ok: true });
      throw new Error("Unknown protected engine request identity.");
    }
    if (result.kind === "error") { this.release(result.id, pending, new Error(result.message)); return jsonResponse({ ok: true }); }
    if (result.kind === "end" && result.complete) {
      if (!pending.completeJson || pending.head) throw new Error("Unexpected complete protected engine response.");
      const { status, headers, bytes, data } = result.complete;
      const body = Buffer.from(data, "base64");
      if (body.length !== bytes || body.toString("base64") !== data) throw new Error("Invalid complete protected engine body.");
      pending.resolve(new Response(body, { status, headers }));
      this.release(result.id, pending);
      return jsonResponse({ ok: true });
    }
    if (result.kind === "head") {
      if (pending.head) throw new Error("Duplicate protected engine response headers.");
      if (pending.checkpoint && (result.status !== 200 || result.headers["content-type"] !== "application/octet-stream" ||
          !/^[a-f0-9]{64}$/.test(result.headers["x-protected-sha256"] ?? ""))) throw new Error("Invalid protected checkpoint response.");
      pending.head = true;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => { pending.body = controller; },
        pull: () => { pending.resume?.(); pending.resume = undefined; },
        cancel: () => { this.release(result.id, pending, undefined, true); this.enqueue({ kind: "cancel", id: result.id }); },
      }, { highWaterMark: CHUNK_BYTES, size: (chunk) => chunk?.byteLength ?? 0 });
      const headers = new Headers();
      for (const [name, value] of Object.entries(result.headers)) {
        if (["content-type", "cache-control"].includes(name.toLowerCase())) headers.set(name, value);
        if (pending.checkpoint && name === "x-protected-sha256") headers.set(name, value);
      }
      const empty = result.status === 204 || result.status === 205 || result.status === 304;
      pending.resolve(new Response(empty ? null : body, { status: result.status, headers }));
      return jsonResponse({ ok: true });
    }
    if (!pending.head || !pending.body) throw new Error("Protected engine body arrived before response headers.");
    if (result.kind === "end") { pending.body.close(); this.release(result.id, pending); return jsonResponse({ ok: true }); }
    const data = Buffer.from(result.data, "base64");
    pending.bytes += data.length;
    if (data.length > CHUNK_BYTES || pending.bytes > MAX_RESPONSE_BYTES) {
      const error = new Error("Protected engine response is too large.");
      this.release(result.id, pending, error, true); this.enqueue({ kind: "cancel", id: result.id }); throw error;
    }
    while ((pending.body.desiredSize ?? 0) <= 0 && this.pending.has(result.id)) {
      await new Promise<void>((resolve) => { pending.resume = resolve; });
      this.signal.throwIfAborted();
    }
    if (this.pending.has(result.id)) pending.body.enqueue(data);
    return jsonResponse({ ok: true });
  }

  private async broker(request: OutboundRequest, signal: AbortSignal): Promise<OutboundResponse> {
    signal.throwIfAborted(); this.signal.throwIfAborted();
    const url = new URL(request.url);
    if (url.origin !== ORIGIN || url.search || url.hash) throw new Error("Unknown protected transport capability destination.");
    if (url.pathname.startsWith("/model/") && request.method === "POST") {
      if (url.pathname !== "/model/chat/completions") throw new Error("Unknown protected model capability.");
      return this.input.handleOutbound(request, signal);
    }
    if (url.pathname === "/tools" && request.method === "POST") {
      const tool = toolSchema.safeParse(parsedBody(request));
      if (!tool.success) throw new Error("Unknown or malformed protected document tool.");
      return jsonResponse(await this.input.handleTool(tool.data, signal));
    }
    if (url.pathname === "/rpc/ready" && request.method === "POST") {
      const ready = z.object({ version: z.literal(2), activationRetries: z.number().int().min(0).max(9999).optional() }).strict().parse(parsedBody(request));
      this.confirmReady();
      this.activationRetryCount ??= ready.activationRetries;
      this.readyResolve(); return jsonResponse({ ok: true });
    }
    if (url.pathname === "/rpc/result" && request.method === "POST") return this.result(parsedBody(request));
    if (url.pathname === "/rpc/next" && request.method === "GET") {
      if (this.polling) throw new Error("Duplicate protected engine command poll.");
      this.polling = true;
      try {
        if (!this.commands.length) await new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout>;
          const wake = () => { clearTimeout(timer); signal.removeEventListener("abort", wake); if (this.wake === wake) this.wake = undefined; resolve(); };
          timer = setTimeout(wake, 20_000);
          this.wake = wake;
          signal.addEventListener("abort", wake, { once: true });
          if (signal.aborted || this.signal.aborted || this.commands.length) wake();
        });
        signal.throwIfAborted(); this.signal.throwIfAborted();
        return jsonResponse(this.commands.shift() ?? { kind: "idle" });
      } finally { this.polling = false; }
    }
    throw new Error("Unknown protected transport capability.");
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.fail(new Error("Protected engine stopped."));
      await Promise.allSettled([...this.fetching]);
      await this.run;
    })();
    return this.stopping;
  }
}
