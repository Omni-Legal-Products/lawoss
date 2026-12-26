import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { proxyOpencodeRequest, startServer } from "./server.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(engineProjectsOnDemand = false, handle?: (request: Request) => Response) {
  const root = await mkdtemp(join(tmpdir(), "legalwork-engine-startup-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  let infoCalls = 0;
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (handle) return handle(request);
    const path = new URL(request.url).pathname;
    if (path === "/api/info") {
      infoCalls++;
      if (request.headers.get("authorization") !== `Basic ${Buffer.from("fixture:private").toString("base64")}`) {
        return new Response(null, { status: 401 });
      }
      return Response.json({ version: "fixture-engine" });
    }
    if (path === "/api/model") return Response.json({ location: { directory: root }, data: [] });
    return Response.json({ message: `Unexpected fixture endpoint ${path}` }, { status: 404 });
  } });
  cleanups.push(() => { engine.stop(true); });
  const startup = Promise.withResolvers<void>();
  startup.promise.catch(() => {});
  const workspace: WorkspaceInfo = { id: "matter", name: "Matter", path: root, preset: "starter", workspaceType: "local" };
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", workspaces: [workspace],
    configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], authorizedRoots: [root], readOnly: false,
    startedAt: 0, tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false, engineProjectsOnDemand, managedEngineStartup: startup.promise };
  const server = await startServer(config);
  cleanups.push(() => server.stop());
  cleanups.push(() => startup.resolve());
  const url = `http://127.0.0.1:${server.port}/workspace/matter/opencode`;
  const get = (path: string) => fetch(`${url}/api/${path}`, { headers: { Authorization: "Bearer fixture-client" } });
  const info = () => fetch(`${url}/info`, { headers: { Authorization: "Bearer fixture-client" } });
  const publish = () => {
    config.opencodeBaseUrl = engine.url.origin;
    config.opencodeUsername = "fixture";
    config.opencodePassword = "private";
    startup.resolve();
  };
  const observeStartupWait = () => {
    const waiting = Promise.withResolvers<void>();
    Object.defineProperty(config, "managedEngineStartup", { get() { waiting.resolve(); return startup.promise; } });
    return waiting.promise;
  };
  return { startup, config, workspace, engineUrl: engine.url.origin, get, url, info, publish, observeStartupWait, infoCalls: () => infoCalls };
}

test("the first authenticated workspace info request waits for the private engine connection", async () => {
  const f = await fixture(true);
  expect((await fetch(`${f.url}/info`)).status).toBe(401);
  const waiting = f.observeStartupWait();
  const info = f.info();
  // Observe the request entering startup before publishing, independent of HTTP scheduling.
  expect(await Promise.race([waiting, info.then(response => response.status)])).toBeUndefined();
  expect((await f.get("provider")).status).toBe(503);
  expect(f.infoCalls()).toBe(0);
  f.publish();
  const response = await info;
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ version: "fixture-engine" });
  expect(f.infoCalls()).toBe(1);
});

test("info still reports unavailable when managed startup fails or no engine starts", async () => {
  const f = await fixture(true);
  f.startup.reject(new Error("engine_start_failed"));
  const failed = await f.info();
  expect(failed.status).toBe(503);
  expect(await failed.json()).toMatchObject({ code: "opencode_unavailable" });
  delete f.config.managedEngineStartup;
  const absent = await f.get("info");
  expect(absent.status).toBe(503);
  expect(await absent.json()).toMatchObject({ code: "opencode_unavailable" });
  expect(f.infoCalls()).toBe(0);
});

test("aborting one info wait leaves startup available for another caller", async () => {
  const f = await fixture(true);
  const waiting = f.observeStartupWait();
  const controller = new AbortController();
  const url = new URL(`${f.url}/info`);
  const request = new Request(url, { signal: controller.signal });
  const first = proxyOpencodeRequest({ config: f.config, workspace: f.workspace, url, request, proxyPath: "/info",
    actor: { type: "remote", scope: "collaborator" } }).catch((error: unknown) => error);
  expect(await Promise.race([waiting, first])).toBeUndefined();
  controller.abort();
  expect(await first).toBe(request.signal.reason);
  f.publish();
  expect((await f.info()).status).toBe(200);
  expect(f.infoCalls()).toBe(1);
});

test("a rejected startup never forwards a waiting info probe to a provisional endpoint", async () => {
  const f = await fixture(true);
  const waiting = f.observeStartupWait();
  const info = f.info();
  await waiting;
  f.config.opencodeBaseUrl = f.engineUrl;
  f.startup.reject(new Error("engine_start_failed"));
  expect((await info).status).toBe(503);
  expect(f.infoCalls()).toBe(0);
});

test("a workspace removed during startup cannot borrow the published engine", async () => {
  const f = await fixture(true);
  const waiting = f.observeStartupWait();
  const info = f.info();
  await waiting;
  f.config.workspaces = [];
  f.publish();
  expect((await info).status).toBe(404);
  expect(f.infoCalls()).toBe(0);
});

test("the model list waits for a starting engine instead of failing", async () => {
  const f = await fixture();
  const models = f.get("model");
  let settled = false;
  void models.then(() => { settled = true; });
  // Other reads still fail fast while the engine starts.
  expect((await f.get("provider")).status).toBe(503);
  expect(settled).toBe(false);
  // As the engine lifecycle publishes it.
  f.config.opencodeBaseUrl = f.engineUrl;
  f.startup.resolve();
  const response = await models;
  expect(response.status, await response.clone().text()).toBe(200);
  expect((await response.json()).data).toEqual([]);
});

test("the model list fails when the engine does not start", async () => {
  const f = await fixture();
  const models = f.get("model");
  f.startup.reject(new Error("engine_start_failed"));
  expect((await models).status).toBe(503);
});

async function restartFixture() {
  const calls: string[] = [];
  let activate: (engine: string) => void = () => {};
  let status = 200;
  function model(engine: string, request: Request): Response {
    const url = new URL(request.url);
    if (url.pathname !== "/api/model") {
      calls.push(`${engine} ${url.pathname}`);
      return new Response(null, { status: 404 });
    }
    const forwarded = url.searchParams.has("caller");
    const authorized = request.headers.get("authorization") === `Basic ${Buffer.from(`fixture:${engine}`).toString("base64")}`;
    calls.push(`${engine} ${forwarded ? "forward" : "activate"} ${authorized ? "authorized" : "wrong credentials"}`);
    // Rotate inside the loopback activation, before the proxy can finish admission.
    if (!forwarded) activate(engine);
    return Response.json({ location: { directory: f.workspace.path }, data: [] }, { status: forwarded ? status : 200 });
  }
  const f = await fixture(false, request => model("first", request));
  const replacement = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => model("second", request) });
  cleanups.push(() => { replacement.stop(true); });
  function publish(baseUrl: string, password: string) {
    Object.assign(f.config, { opencodeBaseUrl: baseUrl, opencodeUsername: "fixture", opencodePassword: password });
    Object.assign(f.workspace, { baseUrl, opencodeUsername: "fixture", opencodePassword: password });
  }
  f.config.managedEngineAvailable = () => true;
  f.config.managedEngineStatus = "ready";
  publish(f.engineUrl, "first");
  f.startup.resolve();
  return { ...f, replacement: replacement.url.origin, publish, async read(onActivation: typeof activate, upstreamStatus = 200) {
    activate = onActivation;
    status = upstreamStatus;
    const response = await f.get("model?caller=1");
    await response.arrayBuffer();
    return { status: response.status, calls };
  } };
}

for (const status of [200, 502]) test(`a managed restart admits and forwards once with fresh credentials, including HTTP ${status}`, async () => {
  const f = await restartFixture();
  expect(await f.read(() => f.publish(f.replacement, "second"), status)).toEqual({
    status, calls: ["first activate authorized", "second activate authorized", "second forward authorized"],
  });
});

for (const change of ["removed", "moved"]) test(`a ${change} workspace cannot follow a managed restart during activation`, async () => {
  const f = await restartFixture();
  expect(await f.read(() => {
    f.publish(f.replacement, "second");
    if (change === "removed") f.config.workspaces = [];
    else f.workspace.path = join(f.workspace.path, "moved");
  })).toEqual({ status: 404, calls: ["first activate authorized"] });
});

test("a second rotation during re-admission fails closed even when only the password changes", async () => {
  const f = await restartFixture();
  expect(await f.read(engine => f.publish(f.replacement, engine === "first" ? "second" : "third"))).toEqual({
    status: 503, calls: ["first activate authorized", "second activate authorized"],
  });
});

test("a host rotation preserves an independent workspace and equivalent directory spelling", async () => {
  const f = await restartFixture();
  f.config.opencodeBaseUrl = f.replacement;
  f.config.opencodePassword = "host";
  f.workspace.baseUrl = `${f.engineUrl}/`;
  f.workspace.directory = `${f.workspace.path}${sep}.${sep}`;
  expect(await f.read(() => {
    f.config.opencodePassword = "rotated";
    f.workspace.baseUrl = f.engineUrl;
    f.workspace.directory = f.workspace.path;
  })).toEqual({ status: 200, calls: ["first activate authorized", "first forward authorized"] });
});

test("a formerly external read cannot borrow the managed replacement", async () => {
  const f = await restartFixture();
  f.config.opencodeBaseUrl = f.replacement;
  f.config.opencodePassword = "host";
  expect(await f.read(() => f.publish(f.replacement, "second"))).toEqual({ status: 503, calls: ["first activate authorized"] });
});

test("a managed read cannot switch to an independent endpoint during admission", async () => {
  const f = await restartFixture();
  expect(await f.read(() => { f.workspace.baseUrl = f.replacement; })).toEqual({ status: 503, calls: ["first activate authorized"] });
});

test("aborting a prompt during activation releases the MCP slot for the next directory", async () => {
  const limit = process.env.LAWOSS_ENGINE_MCP_INSTANCES;
  process.env.LAWOSS_ENGINE_MCP_INSTANCES = "1";
  cleanups.push(() => {
    if (limit === undefined) delete process.env.LAWOSS_ENGINE_MCP_INSTANCES;
    else process.env.LAWOSS_ENGINE_MCP_INSTANCES = limit;
  });
  const controller = new AbortController();
  const calls: string[] = [];
  const f = await fixture(false, (request): Response => {
    const path = new URL(request.url).pathname;
    if (path === "/api/session/chat") return Response.json({ data: {
      id: "chat", projectID: "fixture", location: { directory: f.workspace.path }, time: { created: 1, updated: 1 },
    } });
    if (path === "/api/session/active") return Response.json({ data: {} });
    calls.push(path);
    if (path === "/api/model") controller.abort();
    return new Response(null, { status: 204 });
  });
  f.publish();
  const url = new URL(`${f.url}/api/session/chat/prompt`);
  const request = new Request(url, { method: "POST", body: JSON.stringify({ text: "Test" }), signal: controller.signal });
  const result = await proxyOpencodeRequest({ config: f.config, workspace: f.workspace, url, request, proxyPath: "/session/chat/prompt",
    actor: { type: "remote", scope: "collaborator" } }).catch((error: unknown) => error);
  expect(result).toBe(request.signal.reason);
  const admit = f.config.lawossEngineMcpAdmission;
  if (!admit) throw new Error("Missing MCP admission");
  const release = await admit({ method: "GET", path: "/model", directory: join(f.workspace.path, "next") });
  release();
  expect(calls).toEqual(["/api/model", "/api/debug/location", "/api/model"]);
});
