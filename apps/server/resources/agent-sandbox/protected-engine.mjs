/** Fixed guest launcher. This file and its bundle are measured by the host.
 * RPC travels through the worker's restricted HTTP proxy, never stdout.
 * Engine storage is guest-local; no host workspace/config/auth is mounted.
 * LAWOSS v2: the guest engine is the reviewed OpenCode 2 derivative (`/api/...`). */
import { spawn } from "node:child_process";
import { Agent, createServer, request } from "node:http";
import { copyFile, chmod, lstat, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { once } from "node:events";

const ORIGIN = "http://protected-lawoss.invalid";
const ROOT = "/tmp/home/protected-engine";
const BUNDLE = "/authorized/0";
const MAX_BODY = 4 * 1024 * 1024;
const WORKSPACE = `${ROOT}/workspace`;
const LOCATION = `location%5Bdirectory%5D=${encodeURIComponent(WORKSPACE)}`;
const DOCUMENT_RPC = "lawoss.protected-documents";
const MAX_RESPONSE = 16 * 1024 * 1024;
const CHUNK = 32 * 1024;
// Engine v2 answers location-bound routes with 503 after a fixed 5 s wait for
// location plugin activation. Slow (emulated) guests retry only that response,
// within this launcher-start bound that stays inside the host's 240 s budget.
const INITIALIZATION_DEADLINE = Date.now() + 180_000;
const tasks = new Map();
const lifetime = new AbortController();
// Node 24 can configure its GLOBAL http agent from NODE_USE_ENV_PROXY before
// user code runs. Explicit empty proxyEnv is required even for node:http.
const privateAgent = new Agent({ keepAlive: false, proxyEnv: {} });
let child;
let server;
let phase = "bundle";
let healthState = "unobserved";
let initializationState = "unobserved";
// Closed diagnostics for the failing initialization request; never bodies or messages.
let initializationRequest = "none";
let initializationOutcome = "none";
let activationRetries = 0;
let checkpointing = false;
// Defense in depth; private engine HTTP below uses direct node:http regardless.
process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1,localhost";

function capability(path, body, signal = lifetime.signal) {
  const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  if (data && data.length > MAX_BODY) throw new Error("Capability body exceeds bound");
  return new Promise((resolve, reject) => {
    // Explicit proxy routing: Node's environment proxy support is not assumed.
    const req = request({ agent: privateAgent, hostname: "127.0.0.1", port: 3128, method: data ? "POST" : "GET", path: ORIGIN + path,
      headers: { host: "protected-lawoss.invalid", ...(data ? { "content-type": "application/json", "content-length": String(data.length) } : {}) }, signal }, (res) => {
      const chunks = []; let size = 0;
      res.on("data", (chunk) => { size += chunk.length; if (size > MAX_RESPONSE) res.destroy(new Error("Capability response exceeds bound")); else chunks.push(chunk); });
      res.on("error", reject);
      res.on("end", () => {
        if (res.statusCode !== 200) { reject(new Error("Protected capability refused")); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (error) { reject(error); }
      });
    });
    req.setTimeout(30_000, () => req.destroy(new Error("Capability request timed out")));
    req.on("error", reject); req.end(data);
  });
}

const privateResponses = new WeakMap();
function privateRequest(port, path, method, headers, body, signal) {
  return new Promise((resolve, reject) => {
    const req = request({ agent: privateAgent, hostname: "127.0.0.1", port, path, method, headers, signal }, (response) => {
      // Own both close lifetimes before publishing headers. Abort can happen
      // while a host ACK is pending, before a body iterator is attached.
      const responseClosed = new Promise(done => response.once("close", done));
      response.on("error", () => {});
      privateResponses.set(response, { req, requestClosed, responseClosed });
      resolve(response);
    });
    const requestClosed = new Promise(done => req.once("close", done));
    req.on("error", error => { void requestClosed.then(() => reject(error)); });
    req.end(body);
  });
}

async function closePrivateResponse(response) {
  const owned = privateResponses.get(response);
  response.destroy();
  if (!owned) throw new Error("Unowned private engine response");
  owned.req.destroy();
  await Promise.all([owned.requestClosed, owned.responseClosed]);
  privateResponses.delete(response);
}

class PluginActivationPending extends Error {}

function noteInitialization(request, outcome) {
  if (initializationOutcome !== "none") return;
  initializationRequest = request; initializationOutcome = outcome;
}

// Only the engine's own typed plugin-activation 503 is retryable; the bounded body is
// inspected structurally inside the guest and never published.
async function pluginActivationPending(response) {
  if (response.statusCode !== 503) return false;
  const chunks = []; let size = 0;
  for await (const chunk of response) { size += chunk.length; if (size > 8192) return false; chunks.push(chunk); }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return isRecord(value) && value._tag === "ServiceUnavailableError" && value.service === "plugin";
  } catch { return false; }
}

async function privateJson(port, path, authorization, signal, request, body) {
  const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  let response;
  try { response = await privateRequest(port, path, data ? "POST" : "GET", { authorization, ...(data ? { "content-type": "application/json", "content-length": String(data.length) } : {}) }, data, signal); }
  catch (error) { noteInitialization(request, "transport"); throw error; }
  const chunks = []; let size = 0;
  try {
    if (response.statusCode !== 200) {
      if (await pluginActivationPending(response)) { noteInitialization(request, "plugin-activation"); throw new PluginActivationPending("Location plugins are still activating"); }
      const status = response.statusCode ?? 0;
      noteInitialization(request, status >= 400 && status < 500 ? "status-4xx" : status >= 500 && status < 600 ? "status-5xx" : "status-other");
      if (initializationState === "pending") initializationState = "http-refused";
      throw new Error("Private initialization request refused");
    }
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_RESPONSE) {
        noteInitialization(request, "response-bound");
        if (initializationState === "pending") initializationState = "invalid-json";
        throw new Error("Private initialization response exceeds bound");
      }
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch (error) { noteInitialization(request, "invalid-json"); if (initializationState === "pending") initializationState = "invalid-json"; throw error; }
  } finally { await closePrivateResponse(response); }
}

// The first location-bound read waits for plugin activation. Retry only its typed
// activation 503 until the launcher deadline; every other refusal stays final.
async function activatedModels(port, authorization, signal) {
  while (true) {
    const remaining = INITIALIZATION_DEADLINE - Date.now();
    if (remaining <= 0) { initializationState = "timeout"; throw new Error("Protected plugin activation did not finish"); }
    const expiry = AbortSignal.timeout(remaining);
    initializationRequest = "none"; initializationOutcome = "none";
    try { return await privateJson(port, `/api/model?${LOCATION}`, authorization, AbortSignal.any([signal, expiry]), "model"); }
    catch (error) {
      if (expiry.aborted && !signal.aborted) { initializationState = "timeout"; initializationRequest = "model"; initializationOutcome = "deadline"; throw error; }
      if (!(error instanceof PluginActivationPending)) throw error;
    }
    activationRetries++;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { signal.removeEventListener("abort", aborted); resolve(); }, 200);
      const aborted = () => { clearTimeout(timer); reject(signal.reason); };
      if (signal.aborted) aborted(); else signal.addEventListener("abort", aborted, { once: true });
    });
  }
}

function isRecord(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }

async function initializeEngine(port, authorization, modelId) {
  initializationState = "pending";
  const controller = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, controller.signal]);
  // These pinned metadata APIs materialize the confined location, plugin,
  // provider and tool schemas. They neither request a model nor execute tools.
  try {
    // `GET /api/model` waits for the location's plugin activation; catalog reads
    // (agents, plugin RPC) do not and would otherwise race it.
    const models = await activatedModels(port, authorization, signal);
    const [selected, agents, registry] = await Promise.all([
      privateJson(port, `/api/model/default?${LOCATION}`, authorization, signal, "model-default"),
      privateJson(port, `/api/agent?${LOCATION}`, authorization, signal, "agent"),
      // The document plugin reports the engine's own tool registry after every transform.
      privateJson(port, `/api/rpc/${DOCUMENT_RPC}/schema?${LOCATION}`, authorization, signal, "tool-schema", { input: {} }),
    ]);
    const fixed = (model) => isRecord(model) && model.id === modelId && model.providerID === "protected-documents" && model.enabled === true;
    const listed = isRecord(models) && Array.isArray(models.data) ? models.data : [];
    if (listed.length !== 1 || !fixed(listed[0]) || !isRecord(selected) || !fixed(selected.data) ||
        !isRecord(models.location) || models.location.directory !== WORKSPACE) {
      initializationState = "provider-invalid";
      throw new Error("Fixed protected provider is not initialized");
    }
    const legalwork = isRecord(agents) && Array.isArray(agents.data) ? agents.data.filter(value => value?.id === "legalwork") : [];
    if (legalwork.length !== 1 || legalwork[0].mode !== "primary" || legalwork[0].hidden === true) {
      initializationState = "agent-invalid";
      throw new Error("Fixed protected agent is not initialized");
    }
    const argumentsByTool = {
      lawoss_documents_list: ["offset", "limit"],
      lawoss_documents_read: ["id", "offset", "limit"],
      lawoss_documents_export: ["path", "kind", "outputLanguage", "documentIds", "expectedHash", "entries"],
      lawoss_documents_validate: ["paths", "documentIds", "outputLanguage"],
    };
    const definitions = isRecord(registry) && isRecord(registry.output) && Array.isArray(registry.output.tools) ? registry.output.tools : [];
    for (const [id, names] of Object.entries(argumentsByTool)) {
      const found = definitions.filter(value => value?.id === id);
      const tool = found.length === 1 ? found[0] : undefined;
      if (!tool || tool.codemode !== false || typeof tool.description !== "string" || !tool.description.trim() || !isRecord(tool.input) ||
          tool.input.type !== "object" || !isRecord(tool.input.properties) ||
          names.some(name => !Object.hasOwn(tool.input.properties, name) || !isRecord(tool.input.properties[name]))) {
        initializationState = "tool-schema-invalid";
        throw new Error("Fixed protected tool schema is not initialized");
      }
    }
    initializationState = "ready";
  } catch (error) {
    if (signal.aborted) initializationState = "aborted";
    else if (initializationState === "pending") initializationState = "http-refused";
    throw error;
  } finally { controller.abort(); }
}

async function fileDigest(file, limit = MAX_RESPONSE) {
  const hash = createHash("sha256"); let bytes = 0;
  // Reuse a single fixed-size buffer while measuring the executable.
  // Allocating a new buffer per read touches fresh guest RAM under TCG.
  const source = await open(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (;;) {
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > limit) throw new Error("Measured file exceeds its bound");
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally { await source.close(); }
  return hash.digest("hex");
}

async function checkpoint(command, enginePort, authorization, signal) {
  if (checkpointing) throw new Error("Checkpoint is already in progress");
  checkpointing = true;
  const file = `${ROOT}/tmp/checkpoint.sqlite`;
  let backup, backupClosed;
  try {
    const status = await privateRequest(enginePort, "/api/session/active", "GET", { authorization }, undefined, signal);
    let statusBytes = 0; const parts = [];
    try { for await (const part of status) { statusBytes += part.length; if (statusBytes > 65536) throw new Error("Session status exceeds its bound"); parts.push(part); } }
    finally { await closePrivateResponse(status); }
    const active = JSON.parse(Buffer.concat(parts).toString("utf8"));
    // Engine v2 lists only active sessions; an idle engine returns an empty record.
    if (status.statusCode !== 200 || !isRecord(active) || !isRecord(active.data) || Object.keys(active.data).length) throw new Error("Protected engine is not idle");
    await rm(file, { force: true });
    const python = `import sqlite3,os
source=sqlite3.connect('file:${ROOT}/engine.sqlite?mode=ro',uri=True,timeout=5)
target=sqlite3.connect('${ROOT}/tmp/checkpoint.sqlite',timeout=5)
try:
 page_size=source.execute('PRAGMA page_size').fetchone()[0]
 def bounded(status,remaining,total):
  if total*page_size>${MAX_RESPONSE}: raise ValueError('Checkpoint exceeds its bound')
 source.backup(target,pages=128,progress=bounded,sleep=0.001)
 target.execute('PRAGMA journal_mode=DELETE')
 if target.execute('PRAGMA integrity_check').fetchone()[0]!='ok': raise ValueError('Invalid checkpoint')
finally:
 target.close()
 source.close()
`;
    backup = spawn("/usr/local/bin/python3", ["-I", "-c", python], { stdio: "ignore", shell: false,
      signal: AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(10_000)]) });
    backupClosed = new Promise(resolve => backup.once("close", resolve));
    const [code] = await once(backup, "exit");
    if (code !== 0) throw new Error("Consistent checkpoint failed");
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size < 16 || info.size > MAX_RESPONSE) throw new Error("Invalid checkpoint file");
    const digest = await fileDigest(file);
    await capability("/rpc/result", { kind: "head", id: command.id, status: 200, headers: { "content-type": "application/octet-stream", "x-protected-sha256": digest } }, signal);
    const stream = createReadStream(file, { highWaterMark: CHUNK });
    const streamClosed = new Promise(resolve => stream.once("close", resolve));
    try {
      for await (const part of stream) {
        await capability("/rpc/result", { kind: "chunk", id: command.id, data: part.toString("base64") }, signal);
      }
    } finally { stream.destroy(); await streamClosed; }
  } finally {
    if (backup && backup.exitCode === null && backup.signalCode === null) backup.kill("SIGKILL");
    if (backupClosed) await backupClosed;
    try { await rm(file, { force: true }); }
    finally { checkpointing = false; }
  }
}

// A response already parsed in full needs no second relay request for
// headers and no third for its sole chunk. Never wait here for more bytes.
function completeJson(command, response, headers) {
  if (command.completeJson !== true || command.method !== "GET" || !command.path.startsWith("/api/session/") ||
      response.statusCode !== 200 || !response.complete || response.aborted || response.errored ||
      response.headers["transfer-encoding"] || response.headers["content-encoding"] ||
      !/^application\/json(?:\s*;|$)/i.test(headers["content-type"] ?? "")) return;
  const bytes = response.readableLength;
  if (bytes < 1 || bytes > CHUNK || response.headers["content-length"] !== String(bytes)) return;
  const body = response.read(bytes);
  if (!Buffer.isBuffer(body) || body.length !== bytes) throw new Error("Incomplete protected session reply");
  return { status: 200, headers, bytes, data: body.toString("base64") };
}

async function execute(command, enginePort, authorization) {
  if (!command || !/^[0-9a-f-]{36}$/.test(command.id)) throw new Error("Invalid host request identity");
  if (command.kind === "cancel") { tasks.get(command.id)?.abort(); return; }
  if (command.kind !== "request" || tasks.has(command.id) || tasks.size >= 12 ||
      typeof command.path !== "string" || !command.path.startsWith("/") || command.path.startsWith("//") || command.path.includes("\\") ||
      typeof command.bodyBase64 !== "string" || command.bodyBase64.length > Math.ceil(MAX_BODY / 3) * 4 ||
      !["GET", "POST", "PATCH", "DELETE"].includes(command.method)) throw new Error("Invalid host request");
  const target = new URL(command.path, `http://127.0.0.1:${enginePort}`);
  if (target.origin !== `http://127.0.0.1:${enginePort}`) throw new Error("Invalid private engine origin");
  const controller = new AbortController();
  tasks.set(command.id, controller);
  let terminalAttempted = false;
  try {
    if (target.pathname === "/_protected/checkpoint") {
      if (command.method !== "GET" || target.search || target.hash || command.bodyBase64 !== "") throw new Error("Invalid checkpoint capability");
      await checkpoint(command, enginePort, authorization, AbortSignal.any([lifetime.signal, controller.signal]));
      terminalAttempted = true;
      await capability("/rpc/result", { kind: "end", id: command.id });
      return;
    }
    if (checkpointing && command.method !== "GET") throw new Error("Protected engine checkpoint is in progress");
    const headers = { authorization };
    for (const name of ["accept", "content-type"]) if (typeof command.headers?.[name] === "string") headers[name] = command.headers[name];
    const body = Buffer.from(command.bodyBase64, "base64");
    if (body.length > MAX_BODY) throw new Error("Host request exceeds bound");
    const response = await privateRequest(enginePort, target.pathname + target.search, command.method, headers, body,
      AbortSignal.any([lifetime.signal, controller.signal]));
    let complete;
    try {
      const responseHeaders = Object.fromEntries(Object.entries(response.headers).filter(([name, value]) => ["content-type", "cache-control"].includes(name) && typeof value === "string"));
      complete = completeJson(command, response, responseHeaders);
      if (!complete) {
        await capability("/rpc/result", { kind: "head", id: command.id, status: response.statusCode ?? 502, headers: responseHeaders });
        let size = 0;
        for await (const part of response) {
          size += part.byteLength; if (size > MAX_RESPONSE) throw new Error("Private engine response exceeds bound");
          for (let offset = 0; offset < part.byteLength; offset += CHUNK) {
            controller.signal.throwIfAborted();
            await capability("/rpc/result", { kind: "chunk", id: command.id, data: Buffer.from(part.subarray(offset, offset + CHUNK)).toString("base64") }, AbortSignal.any([lifetime.signal, controller.signal]));
          }
        }
      }
    } finally { await closePrivateResponse(response); }
    if (complete) controller.signal.throwIfAborted();
    terminalAttempted = true;
    await capability("/rpc/result", { kind: "end", id: command.id, complete });
  } catch (error) {
    // A failed terminal ACK is ambiguous; never emit a second terminal frame.
    if (terminalAttempted) throw error;
    if (!controller.signal.aborted && !lifetime.signal.aborted) {
      await capability("/rpc/result", { kind: "error", id: command.id, message: "Private protected engine request failed" });
    }
  } finally {
    tasks.delete(command.id);
    // The host retains the issued credit through END/error/caller cancellation.
    // A caller abort must not cancel this cleanup receipt. Failure propagates to
    // the worker lifetime so no credit can silently remain occupied forever.
    if (!lifetime.signal.aborted) await capability("/rpc/result", { kind: "retired", id: command.id });
  }
}

async function start() {
  const bundle = JSON.parse(await readFile(`${BUNDLE}/config.json`, "utf8"));
  const model = bundle.model;
  if (typeof bundle.engineVersion !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(bundle.engineVersion)) throw new Error("Invalid pinned protected engine version");
  if (!model || typeof model.id !== "string" || !/^[A-Za-z0-9_.:/-]{1,256}$/.test(model.id) ||
      !Number.isInteger(model.context) || !Number.isInteger(model.output) || model.context < 1 || model.output < 1) throw new Error("Invalid fixed protected model");
  await mkdir(ROOT, { recursive: true, mode: 0o700 });
  for (const name of ["workspace", "config", "data", "state", "cache", "bin", "tmp"]) await mkdir(`${ROOT}/${name}`, { mode: 0o700 });
  // The host authenticates the system image and binds this launch to the
  // reviewed ELF. The root is read-only and the build checked the installed
  // ELF against this guest proof. Never execute from the brokered mount.
  phase = "copy-executable";
  let executable = `${ROOT}/bin/opencode`;
  if (bundle.systemEngineSha256 !== undefined) {
    executable = "/opt/legalwork/opencode";
    const proof = JSON.parse(await readFile("/opt/protected-opencode-guest-proof.json", "utf8"));
    if (typeof bundle.systemEngineSha256 !== "string" || !/^[a-f0-9]{64}$/.test(bundle.systemEngineSha256) ||
        proof.binarySha256 !== bundle.systemEngineSha256 ||
        proof.version !== bundle.engineVersion || proof.environment !== "linux-bookworm-guest") {
      throw new Error("Protected system engine does not match the measured bundle");
    }
    // Independently bind the bytes selected for exec, even if a stale
    // image was repackaged with a matching copy of the build receipt.
    if (await fileDigest(executable, 256 * 1024 * 1024) !== bundle.systemEngineSha256) {
      throw new Error("Protected system engine hash mismatch");
    }
  } else {
    await copyFile(`${BUNDLE}/opencode`, executable);
    await chmod(executable, 0o500);
  }
  phase = "restore-checkpoint";
  let snapshot;
  try { snapshot = await lstat(`${BUNDLE}/snapshot.sqlite`); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  if (bundle.checkpointSha256 !== undefined || snapshot) {
    if (typeof bundle.checkpointSha256 !== "string" || !/^[a-f0-9]{64}$/.test(bundle.checkpointSha256) || !snapshot?.isFile() || snapshot.isSymbolicLink() || snapshot.size < 16 || snapshot.size > MAX_RESPONSE) throw new Error("Invalid protected checkpoint binding");
    if (await fileDigest(`${BUNDLE}/snapshot.sqlite`) !== bundle.checkpointSha256) throw new Error("Protected checkpoint hash changed");
    await copyFile(`${BUNDLE}/snapshot.sqlite`, `${ROOT}/engine.sqlite`);
    await chmod(`${ROOT}/engine.sqlite`, 0o600);
  }
  const tools = ["lawoss_documents_list", "lawoss_documents_read", "lawoss_documents_export", "lawoss_documents_validate"];
  // Ordered native rules: deny everything (including Code Mode `execute`), then the four tools.
  const permissions = [{ action: "*", resource: "*", effect: "deny" }, ...tools.map(action => ({ action, resource: "*", effect: "allow" }))];
  const variants = model.variants && typeof model.variants === "object" ? Object.keys(model.variants).filter(id => /^[A-Za-z0-9_.-]{1,64}$/.test(id)).map(id => ({ id })) : [];
  const engineConfig = {
    model: `protected-documents/${model.id}`, default_agent: "legalwork", share: "disabled", update: "disable", snapshots: false,
    plugins: [`${BUNDLE}/plugin`], lsp: false, formatter: false, mcp: { servers: {} }, skills: [], instructions: [], permissions,
    compaction: { auto: false },
    agents: { legalwork: { mode: "primary", description: "Protected LAWOSS document processing", permissions } },
    providers: { "protected-documents": { name: "Protected documents", package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: `${ORIGIN}/model`, apiKey: "guest-relay-no-upstream-credential" },
      models: { [model.id]: { name: typeof model.name === "string" ? model.name : model.id, limit: { context: model.context, output: model.output },
        ...(variants.length ? { variants } : {}) } } } },
  };
  await writeFile(`${ROOT}/config/opencode.json`, JSON.stringify(engineConfig), { mode: 0o400 });
  const password = randomBytes(32).toString("hex");
  const authorization = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  // Port reservation is released immediately before the private child starts;
  // the namespace contains only this worker and its trusted proxy.
  server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No private engine port");
  const port = address.port; await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  phase = "start-engine";
  child = spawn(executable, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: `${ROOT}/workspace`, stdio: ["ignore", "ignore", "ignore"], shell: false,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: ROOT, TMPDIR: `${ROOT}/tmp`, LANG: "C.UTF-8",
      XDG_CONFIG_HOME: `${ROOT}/config`, XDG_DATA_HOME: `${ROOT}/data`, XDG_STATE_HOME: `${ROOT}/state`, XDG_CACHE_HOME: `${ROOT}/cache`,
      OPENCODE_TEST_HOME: ROOT, OPENCODE_DB: `${ROOT}/engine.sqlite`, OPENCODE_CONFIG_DIR: `${ROOT}/config`, OPENCODE_CONFIG: `${ROOT}/config/opencode.json`,
      OPENCODE_PASSWORD: password,
      OPENCODE_DISABLE_PROJECT_CONFIG: "true", OPENCODE_DISABLE_CLAUDE_CODE: "true", OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_DISABLE_AUTOUPDATE: "true",
      OPENCODE_DISABLE_FREE_MODELS: "true", OPENCODE_DISABLE_FFF: "true", OPENCODE_DISABLE_FILEWATCHER: "true",
      HTTP_PROXY: "http://127.0.0.1:3128", HTTPS_PROXY: "http://127.0.0.1:3128", http_proxy: "http://127.0.0.1:3128", https_proxy: "http://127.0.0.1:3128",
      NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", NODE_EXTRA_CA_CERTS: "/tmp/public/ca.pem", SSL_CERT_FILE: "/tmp/public/ca.pem",
    },
  });
  child.once("error", (error) => lifetime.abort(error));
  child.once("exit", () => lifetime.abort(new Error("Protected engine exited")));
  phase = "engine-health";
  const deadline = Date.now() + 120_000;
  while (true) {
    lifetime.signal.throwIfAborted();
    try {
      // Engine v2 instance-free readiness: HTTP 200 /api/info with the pinned version.
      const health = await privateRequest(port, "/api/info", "GET", { authorization }, undefined, AbortSignal.any([lifetime.signal, AbortSignal.timeout(1000)]));
      const chunks = []; let size = 0;
      try { for await (const chunk of health) { size += chunk.length; if (size > 8192) throw new Error("Health body exceeds bound"); chunks.push(chunk); } }
      finally { await closePrivateResponse(health); }
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      healthState = health.statusCode !== 200 ? "http-refused" : !isRecord(value) || typeof value.version !== "string" ? "invalid-health" : value.version !== bundle.engineVersion ? "version-mismatch" : "accepted";
      if (healthState === "accepted") break;
    } catch { healthState = "unreachable"; }
    if (Date.now() >= deadline) throw new Error("Private pinned engine did not become healthy");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  phase = "engine-initialization";
  await initializeEngine(port, authorization, model.id);
  phase = "publish-ready";
  await capability("/rpc/ready", { version: 2, activationRetries: Math.min(activationRetries, 9999) });
  phase = "serve";
  while (!lifetime.signal.aborted) {
    const command = await capability("/rpc/next");
    if (command?.kind === "idle") continue;
    if (command?.kind === "cancel") await execute(command, port, authorization);
    else void execute(command, port, authorization).catch((error) => lifetime.abort(error));
  }
}
process.once("SIGTERM", () => lifetime.abort(new Error("Worker stopped")));
process.once("SIGINT", () => lifetime.abort(new Error("Worker stopped")));
try { await start(); } catch { console.error(`Protected engine failed at ${phase}`); console.error(`Protected engine health state ${healthState}`); console.error(`Protected engine initialization state ${initializationState}`);
  console.error(`Protected engine initialization request ${initializationRequest} ${initializationOutcome}`); console.error(`Protected engine initialization activation-retries ${Math.min(activationRetries, 9999)}`); process.exitCode = 1; }
finally {
  lifetime.abort(); for (const controller of tasks.values()) controller.abort();
  if (child && child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await once(child, "close").catch(() => {}); }
  server?.close(); privateAgent.destroy();
}
