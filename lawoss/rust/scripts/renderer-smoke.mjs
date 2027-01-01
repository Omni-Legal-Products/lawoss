// Run from the repository root after verifying the bundle and the synthetic dataset.
// node lawoss/rust/scripts/renderer-smoke.mjs "apps/desktop/dist-electron/mac-arm64/LAWOSS Rust.app" /path/to/LAWOSS-SK-synthetic-v1
// This loads the package's own production renderer resources via the documented loopback preview.
// The observer sends only test results. It asks for one ordinary embedded-server restart.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseProcessTable, selectTree } from "../../../scripts/memory-budget/memory.mjs";

assert(process.argv.length === 4, "Expected the LAWOSS Rust.app bundle and the verified LAWOSS-SK-synthetic-v1 root");
const bundle = realpathSync(process.argv[2]);
const dataset = realpathSync(process.argv[3]);
assert.equal(process.platform, "darwin");
assert.equal(basename(bundle), "LAWOSS Rust.app");
assert.equal(basename(dataset), "LAWOSS-SK-synthetic-v1");
const executable = join(bundle, "Contents/MacOS/LAWOSS Rust");
const resources = join(bundle, "Contents/Resources");
const ui = realpathSync(join(resources, "app-dist"));
const index = readFileSync(join(ui, "index.html"), "utf8");
const proxy = join(resources, "rust/lawoss-server");
assert(existsSync(executable) && existsSync(proxy) && index.includes("</head>"));
const client = "C001-syn-tatran-automatika-s-r-o";
const fixture = join(dataset, "02_OKF_kancelaria", "Klienti", client);
assert.equal(realpathSync(fixture), fixture);
const root = realpathSync(mkdtempSync(join(tmpdir(), "lawoss-rust-renderer-")));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const dirs = Object.fromEntries(
  ["userdata", "home", "runtime", "config", "data", "cache", "tmp"].map((k) => {
    const dir = join(root, k);
    mkdirSync(dir, { mode: 0o700 });
    return [k, dir];
  }),
);
const home = join(dirs.userdata, "lawoss-domov");
mkdirSync(home);
const workspace = join(root, client);
cpSync(fixture, workspace, { recursive: true });
const entries = [home, workspace].map((path) => ({
  id: "ws_" + createHash("sha256").update(path).digest("hex").slice(0, 12),
  name: basename(path),
  displayName: basename(path),
  path,
  preset: "starter",
  workspaceType: "local",
  appFiles: "outside",
  remoteType: null,
  baseUrl: null,
  directory: null,
  legalworkHostUrl: null,
  legalworkToken: null,
  legalworkClientToken: null,
  legalworkHostToken: null,
  legalworkWorkspaceId: null,
  legalworkWorkspaceName: null,
  sandboxBackend: null,
  sandboxRunId: null,
  sandboxContainerName: null,
}));
const first = entries[0].id;
writeFileSync(
  join(dirs.userdata, "legalwork-workspaces.json"),
  JSON.stringify({
    recoveryCompleted: true,
    selectedId: first,
    watchedId: first,
    activeId: first,
    workspaces: entries,
    selectedWorkspaceId: first,
  }),
);
const nonce = randomUUID();
const launch = Date.now();
const log = (msg) => console.log("[" + ((Date.now() - launch) / 1000).toFixed(2) + "s] " + msg);
const evidence = [];
let failure,
  child,
  forcedShutdown = false;
for (const name of ["SIGINT", "SIGTERM"])
  process.on(name, () => {
    failure = new Error("Interrupted");
  });
let preflight, replacement;
// Track only descendants of this launch. Revalidate their command lines before
// cleanup so a parallel install, profile, or unrelated reused PID is untouched.
const observed = new Map();
function owned() {
  const rows = parseProcessTable(
    execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  const retained = rows.filter((row) => row.command.startsWith(bundle + "/"));
  if (alive()) {
    for (const row of selectTree(rows, child.pid)) {
      if (row.command.startsWith(bundle + "/")) observed.set(row.pid, row.command);
    }
  }
  return retained.filter((row) => observed.get(row.pid) === row.command || row.command.includes(root));
}
const alive = () => child.exitCode === null && child.signalCode === null;
const findProxy = (upstream) => {
  const match = owned().filter(
    (row) => row.ppid === child.pid && row.command === proxy + " --desktop-stdio --upstream " + upstream,
  );
  assert.equal(match.length, 1, "single owned proxy with private configuration required");
  return match[0].pid;
};
async function checkStage(stage, port, signals, settings, bootstrapMatches) {
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  const base = "http://127.0.0.1:" + port;
  const response = await fetch(base + "/lawoss/rust/health", { redirect: "error", signal: AbortSignal.timeout(8000) });
  if (stage === 1) {
    assert.equal(base, preflight.upstream, "renderer did not select the original Node listener");
    assert.equal(response.headers.get("x-lawoss-served-by"), null);
    await response.body?.cancel();
  } else {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-lawoss-served-by"), "rust");
    const health = await response.json();
    assert.equal(health.server, "lawoss-server");
    const upstream = new URL(health.upstream).origin;
    assert.match(upstream, /^http:\/\/127\.0\.0\.1:\d+$/);
    const pid = findProxy(upstream);
    if (stage === 0) preflight = { base, upstream, pid };
    else {
      assert.notEqual(pid, preflight.pid);
      assert.equal(bootstrapMatches, true, "memoized runtimeBootstrap returned a stale connection");
      replacement = { base, upstream, pid };
    }
  }
  assert(Number.isInteger(signals) && signals >= stage && Number.isInteger(settings) && settings >= stage + 1);
  evidence.push({
    stage: ["rust", "node-fallback", "rust-restart"][stage],
    port,
    signals,
    settings,
    rendererIpc: true,
    rendererStorage: true,
    workspaceHttp: 200,
    liveSse: true,
    bootstrapMatches,
  });
  log(JSON.stringify(evidence.at(-1)));
  if (stage === 0) {
    assert.equal(findProxy(preflight.upstream), preflight.pid);
    process.kill(preflight.pid, "SIGKILL");
    log("simulated crash of the owned Rust proxy");
  }
  return stage === 1 ? "restart" : "continue";
}
async function observer(reportPath) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let signals = 0,
    settings = 0,
    last = "";
  window.addEventListener("lawoss:desktop-server-changed", () => signals++);
  window.addEventListener("legalwork-server-settings-changed", () => settings++);
  const send = async (value) =>
    (
      await fetch(reportPath, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
        signal: AbortSignal.timeout(20000),
      })
    ).text();
  const invoke = (...args) => window.__LEGALWORK_ELECTRON__.invokeDesktop(...args);
  let reason = "waiting for startup";
  try {
    for (let stage = 0; stage < 3; stage++) {
      const end = Date.now() + 150000;
      let complete = false;
      while (Date.now() < end) {
        await sleep(350);
        if (!window.__legalworkControl) continue;
        const info = await invoke("legalworkServerInfo");
        if (!info?.running || !info.baseUrl || info.baseUrl === last || !info.clientToken) {
          reason = "desktop IPC";
          continue;
        }
        if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.baseUrl)) throw Error("not loopback");
        if (
          (stage && signals < stage) ||
          localStorage.getItem("legalwork.server.urlOverride") !== info.baseUrl ||
          Number(localStorage.getItem("legalwork.server.port")) !== info.port
        ) {
          reason = "settings";
          continue;
        }
        const headers = { authorization: "Bearer " + info.clientToken };
        const get = (path) =>
          fetch(info.baseUrl + path, { headers, signal: AbortSignal.timeout(12000), redirect: "error" });
        reason = "workspace request";
        const workspaces = await get("/workspaces");
        if (workspaces.status !== 200 || !(await workspaces.json()).items?.length) throw Error(reason);
        reason = "SSE";
        const stream = await get("/sync/events");
        if (!stream.ok || !stream.headers.get("content-type")?.includes("text/event-stream")) throw Error(reason);
        const reader = stream.body.getReader(),
          decoder = new TextDecoder();
        let data = "";
        try {
          while (!data.includes('"resync":true') && data.length < 8192) {
            const part = await reader.read();
            if (part.done) break;
            data += decoder.decode(part.value, { stream: true });
          }
        } finally {
          await reader.cancel();
          reader.releaseLock();
        }
        if (!data.includes('"resync":true')) throw Error(reason);
        reason = "report";
        last = info.baseUrl;
        const boot = stage === 2 ? (await invoke("runtimeBootstrap"))?.legalworkServer : undefined;
        const bootstrapMatches =
          stage !== 2
            ? undefined
            : boot?.baseUrl === info.baseUrl &&
              boot?.clientToken === info.clientToken &&
              boot?.hostToken === info.hostToken;
        const command = await send({ stage, port: info.port, signals, settings, bootstrapMatches });
        if (command === "restart") {
          reason = "server restart";
          await invoke("legalworkServerRestart", { remoteAccessEnabled: false });
        }
        complete = true;
        break;
      }
      if (!complete) throw Error(reason);
    }
  } catch {
    await send({ error: reason, signals, settings });
  }
}
const report = "/probe-" + nonce;
const observerScript = "(" + observer.toString() + ")(" + JSON.stringify(report) + ");";
const types = {
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};
let origin;
const preview = createServer(async (req, res) => {
  try {
    if (req.headers.host !== new URL(origin).host) return res.writeHead(403).end();
    res.setHeader("cache-control", "no-store");
    if (req.url === report && req.method === "POST") {
      assert.equal(req.headers.origin, origin);
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 512) throw Error("oversized report");
      }
      const { stage, port, signals, settings, error, bootstrapMatches } = JSON.parse(body);
      if (error)
        throw Error(
          "Renderer probe failed at " +
            ([
              "waiting for startup",
              "desktop IPC",
              "settings",
              "workspace request",
              "SSE",
              "report",
              "server restart",
            ].includes(error)
              ? error
              : "unknown stage"),
        );
      assert.equal(stage, evidence.length);
      return res.end(await checkStage(stage, port, signals, settings, bootstrapMatches));
    }
    if (req.method !== "GET") return res.writeHead(405).end();
    const pathname = decodeURIComponent(new URL(req.url, origin).pathname);
    if (pathname === "/" || pathname === "/index.html") {
      return res
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(index.replace("</head>", () => "<script>" + observerScript + "</script></head>"));
    }
    const candidate = resolve(ui, "." + pathname);
    if (
      !candidate.startsWith(ui + "/") ||
      !existsSync(candidate) ||
      !realpathSync(candidate).startsWith(ui + "/") ||
      !statSync(candidate).isFile()
    )
      return res.writeHead(404).end();
    res.writeHead(200, { "content-type": types[extname(candidate)] ?? "application/octet-stream" });
    createReadStream(candidate)
      .on("error", () => res.destroy())
      .pipe(res);
  } catch (e) {
    failure = e;
    res.writeHead(500).end();
  }
});
await new Promise((resolve) => preview.listen(0, "127.0.0.1", resolve));
origin = "http://127.0.0.1:" + preview.address().port;
const env = {
  PATH: process.env.PATH,
  LANG: "en_US.UTF-8",
  TMPDIR: dirs.tmp,
  HOME: dirs.home,
  USERPROFILE: dirs.home,
  XDG_CONFIG_HOME: dirs.config,
  XDG_DATA_HOME: dirs.data,
  XDG_CACHE_HOME: dirs.cache,
  LEGALWORK_ELECTRON_USERDATA: dirs.userdata,
  LEGALWORK_PROJECT_DATA_DIR: join(dirs.home, "Projects"),
  LEGALWORK_DATA_DIR: dirs.runtime,
  LEGALWORK_SERVER_CONFIG: join(dirs.runtime, "server.json"),
  LEGALWORK_RUNTIME_DB: join(dirs.runtime, "runtime.db"),
  OPENCODE_DB: join(dirs.runtime, "opencode.db"),
  LEGALWORK_WORKSPACES: JSON.stringify([workspace]),
  LEGALWORK_OCR_AUTO_DOWNLOAD: "0",
  LEGALWORK_WORD_ADDIN: "0",
  LAWOSS_DEV_MOCK_KEYCHAIN: "1",
  LEGALWORK_ELECTRON_START_URL: origin + "/",
};
try {
  child = spawn(executable, ["--use-mock-keychain"], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stderr, child.stdout])
    stream.on("data", (chunk) => {
      if (chunk.toString().includes("[shutdown] Graceful shutdown exceeded")) forcedShutdown = true;
    });
  child.once("error", (e) => (failure = e));
  log("launched isolated package with bundled renderer and loopback observer");
  while (!failure && alive() && !replacement && Date.now() - launch < 450000) await delay(400);
  if (failure) throw failure;
  assert(replacement && alive(), "missing successful Rust restart");
  assert.equal(evidence.length, 3);
  assert(!owned().some((row) => row.pid === preflight.pid), "old proxy survived crash");
  assert.equal(findProxy(replacement.upstream), replacement.pid);
} finally {
  preview.close();
  preview.closeAllConnections();
  if (child?.pid) {
    if (alive()) {
      owned();
      try {
        execFileSync(
          "osascript",
          [
            "-l",
            "JavaScript",
            "-e",
            'ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(' +
              child.pid +
              ").terminate",
          ],
          { timeout: 5000, stdio: "ignore" },
        );
      } catch {
        log("normal quit request unavailable");
      }
    }
    const end = Date.now() + 30000;
    while (alive() && Date.now() < end) await delay(200);
    await delay(1200);
    const left = owned();
    for (const row of left) {
      try {
        process.kill(row.pid, "SIGTERM");
      } catch {}
    }
    if (left.length) await delay(1000);
    const stuck = owned();
    for (const row of stuck) {
      try {
        process.kill(row.pid, "SIGKILL");
      } catch {}
    }
    if (stuck.length) await delay(1000);
    log("remaining after ordinary quit=" + left.length + ", forced timeout=" + forcedShutdown);
    if (left.length || forcedShutdown || child.exitCode !== 0 || child.signalCode !== null || owned().length)
      process.exitCode = 1;
  }
}
if (!process.exitCode) log("PASS renderer switch, proxy restart and authenticated SSE");
