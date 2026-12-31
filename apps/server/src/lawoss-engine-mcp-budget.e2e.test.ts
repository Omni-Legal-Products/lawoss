// LAWOSS: rozpočet RAM 2 GB (issue #367, ADR 0017) na engine v2 (OpenCode 2.1.4).
// Lokácia enginu (priečinok) postaví pri prvej požiadavke svoje pluginy aj všetky MCP a drží ich.
// Server smie lokáciu postaviť len pre otvoreného klienta, drží najviac LAWOSS_ENGINE_MCP_INSTANCES
// takých a nečinnú uvoľní cez `DELETE /api/debug/location`. Falošný engine hovorí protokolom v2.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

type EngineRequest = { method: string; pathname: string; location: string | null };

const saved = { budget: process.env.LAWOSS_ENGINE_MCP_INSTANCES, db: process.env.LEGALWORK_RUNTIME_DB };
const cleanup: Array<() => unknown> = [];
beforeAll(() => { process.env.LAWOSS_ENGINE_MCP_INSTANCES = "1"; });
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });
afterAll(() => {
  for (const [key, value] of [["LAWOSS_ENGINE_MCP_INSTANCES", saved.budget], ["LEGALWORK_RUNTIME_DB", saved.db]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** Paths of the v2 engine that never build a location (protocol/src/groups, no location middleware). */
const LOCATION_FREE = new Set(["/api/info", "/api/session/active"]);
const SHARED_CATALOG = ["model", "model/default", "provider", "integration", "mcp"];

async function fixture() {
  // The test preload provisions this private scratch parent. A large system
  // temp directory must not dominate client-root discovery.
  const root = await realpath(await mkdtemp(join(import.meta.dir, "../../../.legalwork/scratch/lawoss-engine-mcp-budget-v2-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const paths = ["a", "b", "c"].map((name) => join(root, name));
  await Promise.all(paths.map((path) => mkdir(path)));
  process.env.LEGALWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  const requests: EngineRequest[] = [];
  /** Running chats: session ID → its location directory. */
  const running = new Map<string, string>();
  /** Chats that exist but do not run: session ID → its location directory. */
  const chats = new Map<string, string>();
  /** Zadržané odpovede `GET /api/location` (výpis rozhovorov bočného panela), kým test nepovie. */
  const held: { gate: Promise<void> | null; beforeEviction?: () => Promise<void> } = { gate: null };
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    const header = request.headers.get("x-opencode-directory");
    const location = url.searchParams.get("location[directory]") ?? (header ? decodeURIComponent(header) : null);
    requests.push({ method: request.method, pathname: url.pathname, location });
    if (url.pathname === "/api/info") return Response.json({ version: "2.1.4-legalwork.lawoss-project-stop.1", pid: process.pid });
    if (url.pathname === "/api/session/active") return Response.json({ data: Object.fromEntries([...running.keys()].map(id => [id, { type: "running" }])) });
    const session = url.pathname.match(/^\/api\/session\/([^/]+)$/);
    const chatFolder = session && request.method === "GET" ? running.get(session[1]!) ?? chats.get(session[1]!) : undefined;
    if (session && chatFolder) return Response.json({ data: { id: session[1], projectID: "p", location: { directory: chatFolder }, time: { created: 1, updated: 1 } } });
    if (request.method === "PATCH" || /^\/api\/session\/[^/]+\/(?:agent|model)$/.test(url.pathname)) return new Response(null, { status: 204 });
    if (request.method === "POST" && /^\/api\/session\/[^/]+\/prompt$/.test(url.pathname)) {
      const { id } = await request.json() as { id: string };
      return Response.json({ data: { id, sessionID: url.pathname.split("/")[3], type: "user", delivery: "queue" } });
    }
    if (url.pathname === "/api/debug/location") {
      await held.beforeEviction?.();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/location") {
      if (held.gate) await held.gate;
      return Response.json({ directory: location, project: { id: "global", directory: "/" } });
    }
    if (url.pathname === "/api/mcp") return Response.json({ location: { directory: location }, data: [] });
    // The proxy validates the envelope of the shared catalog before it reaches the window.
    if (/^\/api\/(?:model(?:\/default)?|provider|integration)$/.test(url.pathname)) {
      return Response.json({ location: { directory: location, project: { id: "global", directory: "/" } }, data: url.pathname.endsWith("/default") ? null : [] });
    }
    // Config documents of a location (connector display after a change): none beyond the app's own.
    if (url.pathname === "/api/config") return Response.json([]);
    if (/^\/api\/experimental\/mcp\/[^/]+\/disconnect$/.test(url.pathname)) return new Response(null, { status: 204 });
    return Response.json({ data: [] });
  } });
  cleanup.push(() => engine.stop(true));
  const baseUrl = `http://127.0.0.1:${engine.port}`;
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "client", hostToken: "host",
    configPath: join(root, "server.json"), engineProjectsOnDemand: true,
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: paths.map((path, index) => ({ id: `ws_${"abc"[index]}`, name: `Klient ${index}`, path, preset: "starter", workspaceType: "local", baseUrl })),
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli",
    logFormat: "pretty", logRequests: false,
  };
  const startup = startServer(config);
  cleanup.push(async () => (await startup.catch(() => undefined))?.stop());
  const server = await startup;
  const base = `http://127.0.0.1:${server.port}`;
  const openMcp = async (workspaceId: string) => {
    const response = await fetch(`${base}/workspace/${workspaceId}/opencode/mcp`, { headers: { Authorization: "Bearer client" } });
    await response.arrayBuffer();
    return response.status;
  };
  /** Location-bound requests (each builds its location if needed) in order. */
  const locationRequests = () => requests.filter(entry => entry.location !== null && !(entry.method === "DELETE" && entry.pathname === "/api/debug/location"));
  /** Locations built, one per admission into the budget: the admission first activates the location (`GET /api/model`). */
  const locationsBuilt = () => locationRequests().filter(entry => entry.method === "GET" && entry.pathname === "/api/model").map(entry => entry.location);
  /** The first request into each location after its admission must be the activation, never the forwarded request. */
  const unactivated = () => locationRequests().filter((entry, index, all) => (index === 0 || all[index - 1]!.location !== entry.location)
    && !(entry.method === "GET" && entry.pathname === "/api/model"));
  const evictions = () => requests.filter(entry => entry.method === "DELETE" && entry.pathname === "/api/debug/location").map(entry => entry.location);
  return { base, config, paths, requests, running, chats, held, openMcp, locationsBuilt, evictions, unactivated };
}

test("large workbook downloads release only idle managed locations before opening the current file", async () => {
  const { config, base, paths, openMcp, evictions, running, requests, held } = await fixture();
  const root = paths[0]!;
  const workbook = join(root, "book.XLSX");
  const large = Buffer.alloc(1024 * 1024, 42);
  await writeFile(workbook, large);
  await writeFile(join(root, "small.xlsx"), "small");
  await writeFile(join(root, "large.bin"), large);
  config.opencodeBaseUrl = config.workspaces[0]!.baseUrl;
  let allowed = true, checks = 0;
  config.canReleaseIdleLocations = url => { checks++; return allowed && url === config.opencodeBaseUrl; };
  const read = async (path: string) => {
    const response = await fetch(`${base}/workspace/ws_a/files/raw?path=${path}`, { headers: { Authorization: "Bearer client" } });
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = await stat(join(root, path));
    expect(Number(response.headers.get("X-LegalWork-Updated-At"))).toBe(actual.mtimeMs);
    expect(bytes.length).toBe(actual.size);
    return bytes;
  };
  expect(await openMcp("ws_a")).toBe(200);
  expect((await read("small.xlsx")).toString()).toBe("small");
  expect((await read("large.bin")).equals(large)).toBe(true);
  expect(checks).toBe(0);
  allowed = false;
  expect((await read("book.XLSX")).equals(large)).toBe(true);
  expect(checks).toBeGreaterThan(0);
  expect(evictions()).toEqual([]);
  allowed = true;
  running.set("ses_busy", root);
  expect((await read("book.XLSX")).equals(large)).toBe(true);
  expect(requests.some(entry => entry.pathname === "/api/session/ses_busy")).toBe(true);
  expect(evictions()).toEqual([]);
  running.clear();
  held.beforeEviction = () => writeFile(workbook, "updated during release");
  expect((await read("book.XLSX")).toString()).toBe("updated during release");
  expect(evictions()).toEqual([root]);

  // The background catalog refresh that follows a file open must not launch all connectors again.
  const catalog = async (path: string, residentOnly: boolean) => {
    const headers = new Headers({ Authorization: "Bearer client" });
    if (residentOnly) headers.set("X-Lawoss-Resident-Only", "1");
    const response = await fetch(`${base}/workspace/ws_a/opencode/api/${path}`, { headers });
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
  const afterRelease = requests.length;
  for (const path of SHARED_CATALOG) {
    expect(await catalog(path, true)).toMatchObject({ status: 409, body: { code: "mcp_inactive" } });
  }
  expect((await catalog("session/active", true)).status).toBe(200);
  expect(requests.slice(afterRelease).filter(entry => !LOCATION_FREE.has(entry.pathname))).toEqual([]);
  expect((await catalog("model", false)).status).toBe(200);
  const reopened = requests.length;
  for (const path of SHARED_CATALOG) expect((await catalog(path, true)).status).toBe(200);
  expect(requests.slice(reopened).filter(entry => entry.location === root).map(entry => entry.pathname))
    .toEqual(SHARED_CATALOG.map(path => `/api/${path}`));
});

test("internal admission skips workspace lookups only for location-free engine requests", async () => {
  const { config, paths, locationsBuilt } = await fixture();
  const admit = config.lawossEngineMcpAdmission;
  if (!admit) throw new Error("Missing MCP admission hook");
  const directory = paths[2]!;
  const original = config.workspaces;
  let reads = 0;
  config.workspaces = new Proxy(original, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  try {
    for (const [method, path] of [["GET", "/api/session/active"], ["HEAD", "/api/session/s1/message"], ["POST", "/session/s1/interrupt"]] as const) {
      const release = await admit({ method, path, directory });
      release();
    }
    expect(reads).toBe(0);
    expect(locationsBuilt()).toEqual([]);
    const release = await admit({ method: "GET", path: "/api/model", directory });
    release();
    expect(reads).toBeGreaterThan(0);
    expect(locationsBuilt()).toEqual([directory]);
  } finally {
    config.workspaces = original;
  }
});

test("engine v2: MCP sa spustí len pre otvoreného klienta, ďalší otvorený klient uvoľní nečinného", async () => {
  const { paths: [a, b, c], openMcp, locationsBuilt, evictions, unactivated } = await fixture();
  expect(await openMcp("ws_a")).toBe(200);
  expect(locationsBuilt()).toEqual([a]);
  expect(evictions()).toEqual([]);
  expect(await openMcp("ws_b")).toBe(200);
  // Klient A je nečinný a nad limitom 1: jeho lokácia (pluginy a MCP procesy) sa uvoľní pred B.
  expect(evictions()).toEqual([a]);
  expect(locationsBuilt()).toEqual([a, b]);
  // Neotvorený klient C nedostal ani jednu požiadavku viazanú na lokáciu.
  expect(locationsBuilt()).not.toContain(c);
  expect(evictions()).not.toContain(c);
  expect(unactivated()).toEqual([]);
});

test("engine v2: bežiaci chat sa neuvoľní, ani keď sa otvorí iný klient", async () => {
  const { paths: [a, b, c], running, openMcp, evictions, locationsBuilt, unactivated } = await fixture();
  expect(await openMcp("ws_a")).toBe(200);
  running.set("ses_a", a!);
  expect(await openMcp("ws_b")).toBe(200);
  expect(evictions()).toEqual([]);
  running.delete("ses_a");
  // Po dobehnutí chatu ďalší otvorený klient uvoľní oba nečinné, najdlhšie neotvorený prvý.
  expect(await openMcp("ws_c")).toBe(200);
  expect(evictions()).toEqual([a, b]);
  expect(locationsBuilt()).toEqual([a, b, c]);
  expect(unactivated()).toEqual([]);
});

test("engine v2: zisťovanie behu a pripravenosť nestavajú lokáciu (náhrada v1 /path a /session/status)", async () => {
  const { paths: [a], running, requests, openMcp } = await fixture();
  expect(await openMcp("ws_a")).toBe(200);
  running.set("ses_a", a!);
  expect(await openMcp("ws_b")).toBe(200);
  // v1 trasy (/path, /instance/dispose, /session/status, /mcp bez /api) sa už nepoužijú.
  expect(requests.filter(entry => !entry.pathname.startsWith("/api/"))).toEqual([]);
  // Dotaz na bežiace chaty a ich priečinok ide mimo lokácie, takže sám nespustí MCP.
  const probes = requests.filter(entry => LOCATION_FREE.has(entry.pathname) || /^\/api\/session\/[^/]+$/.test(entry.pathname));
  expect(probes.length).toBeGreaterThan(0);
  expect(probes.every(entry => entry.location === null)).toBe(true);
});

test("#436: odstránenie spoločného pripojenia neotvorí neotvorených klientov a zapíše konfiguráciu raz", async () => {
  const { base, paths: [a, b, c], requests, openMcp } = await fixture();
  const headers = { Authorization: "Bearer client", "Content-Type": "application/json" };
  expect(await openMcp("ws_a")).toBe(200);
  const added = await fetch(`${base}/workspace/ws_a/mcp`, { method: "POST", headers,
    body: JSON.stringify({ name: "orsr", scope: "global", config: { type: "local", command: ["node", "orsr.mjs"], enabled: true } }) });
  expect(added.status).toBe(200);
  await added.arrayBuffer();
  requests.length = 0;
  const removed = await fetch(`${base}/workspace/ws_a/mcp/orsr`, { method: "DELETE", headers });
  expect(removed.status).toBe(200);
  await removed.arrayBuffer();
  const touched = new Set(requests.filter(entry => entry.location !== null && !(entry.method === "DELETE" && entry.pathname === "/api/debug/location")).map(entry => entry.location));
  // Len otvorený klient A: neotvorení B a C si pri otvorení prečítajú zverejnenú konfiguráciu bez pripojenia.
  expect([...touched]).toEqual([a]);
  expect(touched.has(b!) || touched.has(c!)).toBe(false);
  expect(requests.filter(entry => entry.pathname === "/api/experimental/mcp/orsr/disconnect").map(entry => entry.location)).toEqual([a]);
});

test("#367: otvorenie ďalšieho klienta počká na dobehnutý výpis predošlého, dve sady MCP nebežia naraz", async () => {
  const { base, paths: [a, b], requests, held, openMcp, locationsBuilt, evictions, unactivated } = await fixture();
  expect(await openMcp("ws_a")).toBe(200);
  let finish = () => {};
  held.gate = new Promise<void>((resolve) => { finish = resolve; });
  // Bočný panel číta priečinok A (GET /api/location), keď používateľ otvára B.
  const listing = fetch(`${base}/workspace/ws_a/opencode/api/location`, { headers: { Authorization: "Bearer client" } });
  while (!requests.some(entry => entry.pathname === "/api/location")) await Bun.sleep(5);
  const opening = openMcp("ws_b");
  await Bun.sleep(100);
  expect(locationsBuilt()).toEqual([a]);
  finish();
  expect((await listing).status).toBe(200);
  expect(await opening).toBe(200);
  expect(evictions()).toEqual([a]);
  expect(locationsBuilt()).toEqual([a, b]);
  // A sa uvoľnil skôr, než B dostal prvú požiadavku.
  const evicted = requests.findIndex(entry => entry.method === "DELETE" && entry.pathname === "/api/debug/location");
  expect(requests.findIndex(entry => entry.location === b)).toBeGreaterThan(evicted);
  expect(unactivated()).toEqual([]);
});

test("#367: kým beží priečinok prípadu, stav a modely klienta aj jeho ďalších prípadov idú z neho; druhá sada MCP nevznikne", async () => {
  const { base, paths: [a, b], requests, openMcp, locationsBuilt, evictions, unactivated } = await fixture();
  const matter = join(a!, "Spisy", "M001"), other = join(a!, "Spisy", "M002");
  await Promise.all([matter, other].map(path => mkdir(path, { recursive: true })));
  const read = async (path: string, directory?: string) => {
    const query = directory ? `?${new URLSearchParams({ "location[directory]": directory })}` : "";
    const response = await fetch(`${base}/workspace/ws_a/opencode/api/${path}${query}`, { headers: { Authorization: "Bearer client" } });
    await response.arrayBuffer();
    return response.status;
  };
  // Klient je otvorený; samotné otvorenie chatu prípadu (čítanie modelov a stavu) druhý priečinok nespustí.
  expect(await read("model", a)).toBe(200);
  for (const path of SHARED_CATALOG) expect([path, await read(path, matter)]).toEqual([path, 200]);
  expect(locationsBuilt().filter((location, index, all) => location !== all[index - 1])).toEqual([a]);
  expect(evictions()).toEqual([]);
  // Práca v prípade ho spustí: odteraz je jediný spustený priečinok klienta a zastupuje klienta aj druhý otvorený prípad.
  expect(await read("command", matter)).toBe(200);
  expect(evictions()).toEqual([a]);
  requests.length = 0;
  for (const path of SHARED_CATALOG) expect([path, await read(path, a), await read(path), await read(path, other), await read(path, matter)]).toEqual([path, 200, 200, 200, 200]);
  expect([...new Set(requests.filter(entry => entry.location !== null).map(entry => entry.location))]).toEqual([matter]);
  expect(evictions()).toEqual([]);
  // Iné než spoločné čítania ostávajú v priečinku klienta a iný klient dostane vlastný.
  expect(await read("command", a)).toBe(200);
  expect(requests.at(-1)?.location).toBe(a);
  expect(await openMcp("ws_b")).toBe(200);
  expect(locationsBuilt().at(-1)).toBe(b);
  expect(unactivated()).toEqual([]);
});

test("#367: správy odoslané naraz v dvoch prípadoch spustia každý prípad raz a priečinok klienta nie", async () => {
  const { base, paths: [a], requests, chats, locationsBuilt, evictions } = await fixture();
  const matters = ["M001", "M002"].map(name => join(a!, "Spisy", name));
  await Promise.all(matters.map(path => mkdir(path, { recursive: true })));
  matters.forEach((path, index) => chats.set(`ses_${index}`, path));
  const send = async (chat: string, id: string) => {
    const response = await fetch(`${base}/workspace/ws_a/sessions/${chat}/dispatch`, { method: "POST", headers: { Authorization: "Bearer client", "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "prompt", id, text: "Zhrň spis", agent: "build", model: { providerID: "fixture", id: "fixture" } }) });
    return [response.status, await response.json()];
  };
  const sent = await Promise.all([send("ses_0", "msg_a"), send("ses_1", "msg_b")]);
  expect(sent).toEqual([[200, { accepted: true, messageID: "msg_a", staged: true }], [200, { accepted: true, messageID: "msg_b", staged: true }]]);
  const steps = () => requests.filter(entry => /^\/api\/session\/ses_\d\/(?:agent|model|prompt)$/.test(entry.pathname) || entry.method === "PATCH").length;
  for (let i = 0; i < 200 && steps() < 8; i++) await Bun.sleep(10);
  expect(steps()).toBe(8);
  expect(locationsBuilt().sort()).toEqual(matters);
  expect(evictions()).toEqual([]);
});
