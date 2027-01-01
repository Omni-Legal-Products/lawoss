#!/usr/bin/env node
// LAWOSS: brána rozpočtu RAM 2 GB (issue #367).
//
// Spustí zabalenú aplikáciu s izolovaným profilom a syntetickými klientmi
// (SYNTHETIC_DATA.md), nainštaluje balík LAWOSS Marketplace cez rovnaké API
// ako okno, postupne otvorí niekoľko klientov a priebežne zmeria fyzickú
// pamäť celého stromu procesov (macOS physical footprint, Linux PSS, Windows private working set).
// Skončí chybou, keď špička prekročí rozpočet alebo po ukončení ostanú siroty.
//
//   node scripts/memory-budget/run.mjs --app <executable> --dataset <LAWOSS-SK-synthetic-v1>
//     [--marketplace-repo <git checkout lawoss-marketplace>] [--marketplace-ref <sha>] [--bundle sk-zaklad]
//     [--rust-front] [--search] [--xlsx] [--ocr-models <local cache containing det.onnx, rec.onnx, inference.yml, layout/inference.onnx>]
//     [--clients 10] [--open 4] [--open-every 40] [--settle 30] [--budget-mb 2048] [--out <dir>]
//
// Sieť: bez --marketplace-repo sa balík neinštaluje. S ním sa súbory pluginov
// čítajú z lokálneho checkoutu (zrkadlo GitHub API), npm z registra.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { marketplaceGit } from "./marketplace.mjs";
import { cleanExit, measureFootprints, parseFootprints, parseProcessTable, planClientVisits, processKind, selectTree, summarize, treeSample, windowsCoverage } from "./memory.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
function arg(name, fallback) {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error("Missing value for " + name);
  return value;
}
const app = arg("--app");
const dataset = arg("--dataset");
if (!app || !dataset) {
  process.stderr.write("Usage: run.mjs --app <packaged executable> --dataset <LAWOSS-SK-synthetic-v1> [options]\n");
  process.exit(2);
}
const options = {
  rustFront: argv.includes("--rust-front"),
  search: argv.includes("--search"),
  xlsx: argv.includes("--xlsx"),
  ocrModels: arg("--ocr-models", ""),
  marketplaceRepo: arg("--marketplace-repo", ""),
  // Iný commit Marketplace než snapshot (overenie PR v lawoss-marketplace).
  marketplaceRef: arg("--marketplace-ref", ""),
  bundle: arg("--bundle", "sk-zaklad"),
  clients: Number(arg("--clients", "10")),
  open: Number(arg("--open", "4")),
  openEvery: Number(arg("--open-every", "40")),
  settle: Number(arg("--settle", "30")),
  budgetMb: Number(arg("--budget-mb", "2048")),
  out: resolve(arg("--out", join(repoRoot, ".work", "memory-budget"))),
};
if (![options.clients, options.open].every(value => Number.isSafeInteger(value) && value > 0) || options.open > options.clients
  || ![options.openEvery, options.settle, options.budgetMb].every(value => Number.isFinite(value) && value > 0)) {
  throw new Error("Invalid client counts, timing or RAM budget");
}
const windows = process.platform === "win32";
const executable = realpathSync(app);
const t0 = Date.now();
const seconds = () => (Date.now() - t0) / 1000;
const log = (message) => process.stdout.write(`[memory-budget ${seconds()}s] ${message}\n`);

// --- izolovaný profil so syntetickými klientmi -------------------------------
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "lawoss-memory-budget-")));
process.once("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: windows ? 5 : 0 }));
const dirs = Object.fromEntries(["userdata", "runtime", "home", "config", "data", "cache"].map((name) => {
  const path = join(root, name);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return [name, path];
}));
if (windows) {
  // Match packaged startup, including Windows known folders, without opening a release feed.
  for (const name of ["Documents", "Projects", "state"]) mkdirSync(join(dirs.home, name));
  const { createUpdaterPreferences } = await import("../../apps/desktop/electron/updater-preferences.mjs");
  await createUpdaterPreferences({ getPath: () => dirs.userdata }).write({ autoCheck: false, autoDownload: false });
}
// Read the same physical footprint as top MEM without launching top on every sample.
const samplerPath = process.platform === "darwin" ? join(root, "footprint") : null;
if (samplerPath) execFileSync("xcrun", ["clang", "-O2", join(repoRoot, "scripts/memory-budget/footprint.c"), "-o", samplerPath], { timeout: 60_000 });
const office = join(root, "office");
cpSync(join(dataset, "02_OKF_kancelaria"), office, { recursive: true });
const clientNames = readdirSync(join(office, "Klienti")).sort().slice(0, options.clients);
if (clientNames.length !== options.clients) throw new Error("Incomplete synthetic client set");
const clientPaths = clientNames.map((name) => join(office, "Klienti", name));
const workspaceId = (path) => `ws_${createHash("sha256").update(path).digest("hex").slice(0, 12)}`;
const home = join(dirs.userdata, "lawoss-domov");
mkdirSync(home, { recursive: true });
const search = options.search ? await import("./search.mjs") : null;
const workbook = options.xlsx ? await import("./workbook.mjs") : null;
const workbookHash = await workbook?.seedWorkbook(clientPaths[0]);
const ocr = options.ocrModels ? await import("./ocr.mjs") : null;
const input = await ocr?.stageOcr(dirs.runtime, dataset, options.ocrModels);
await search?.seedSearch(home);
// Register ako po onboardingu (apps/desktop/electron/workspace-store.mjs): domov + klienti.
const entry = (path, name) => ({ id: workspaceId(path), name, path, preset: "starter", workspaceType: "local", remoteType: null, baseUrl: null, directory: null,
  displayName: name, appFiles: "outside", legalworkHostUrl: null, legalworkToken: null, legalworkClientToken: null, legalworkHostToken: null,
  legalworkWorkspaceId: null, legalworkWorkspaceName: null, sandboxBackend: null, sandboxRunId: null, sandboxContainerName: null });
const registry = [entry(home, "LAWOSS"), ...clientPaths.map((path, index) => entry(path, clientNames[index]))];
writeFileSync(join(dirs.userdata, "legalwork-workspaces.json"), JSON.stringify({ recoveryCompleted: true, selectedId: registry[0].id,
  watchedId: registry[0].id, activeId: registry[0].id, workspaces: registry, selectedWorkspaceId: registry[0].id }, null, 2));

// --- lokálne zrkadlo GitHub API pre LAWOSS Marketplace ------------------------
const git = options.marketplaceRepo ? marketplaceGit(options.marketplaceRepo) : null;
let mirror = null;
if (git) {
  mirror = createServer(async (request, response) => {
    const send = (status, body, type = "application/json") => { response.writeHead(status, { "content-type": type }); response.end(body); };
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const tree = url.pathname.match(/^\/api\/repos\/[^/]+\/[^/]+\/git\/trees\/([0-9a-f]{40})$/);
      if (tree) {
        const rows = (await git.read("ls-tree", "-r", "--full-tree", tree[1])).toString().split("\n").filter(Boolean).map((line) => {
          const [meta, path] = line.split("\t");
          const [mode, type, sha] = meta.split(" ");
          return { path, mode, type, sha };
        });
        return send(200, JSON.stringify({ sha: tree[1], tree: rows, truncated: false }));
      }
      if (/^\/api\/repos\/[^/]+\/[^/]+$/.test(url.pathname)) return send(200, JSON.stringify({ default_branch: "main" }));
      const raw = url.pathname.match(/^\/raw\/[^/]+\/[^/]+\/([0-9a-f]{40})\/(.+)$/);
      if (raw) return send(200, await git.read("show", `${raw[1]}:${decodeURIComponent(raw[2])}`), "application/octet-stream");
      return send(404, JSON.stringify({ message: "Not Found" }));
    } catch {
      return send(404, JSON.stringify({ message: "Not Found" }));
    }
  });
  await new Promise((resolveListen) => mirror.listen(0, "127.0.0.1", resolveListen));
}
const mirrorBase = mirror ? `http://127.0.0.1:${mirror.address().port}` : null;

// --- spustenie aplikácie -----------------------------------------------------
const inherited = Object.fromEntries(["PATH", ...(windows ? ["SystemRoot", "COMSPEC", "WINDIR", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS", "USERNAME"] : []), "TMPDIR", "LANG", "TERM", "USER", "LOGNAME", "DISPLAY", "XAUTHORITY"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
const env = {
  ...(windows ? {
    USERPROFILE: dirs.home, APPDATA: dirs.config, LOCALAPPDATA: dirs.data, TEMP: dirs.cache, TMP: dirs.cache,
    XDG_STATE_HOME: join(dirs.home, "state"), LEGALWORK_ENGINE_STORAGE_DIR: dirs.runtime,
    LEGALWORK_DESKTOP_BOOTSTRAP_PATH: join(dirs.runtime, "desktop-bootstrap.json"),
    LEGALWORK_ELECTRON_APP_IDENTIFIER: "app.lawoss.memory-test", LEGALWORK_ELECTRON_APP_NAME: "LAWOSS Memory Test",
  } : {}),
  ...inherited, HOME: dirs.home, XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_CACHE_HOME: dirs.cache,
  LEGALWORK_OCR_AUTO_DOWNLOAD: "0", NODE_OPTIONS: "", ELECTRON_RUN_AS_NODE: "", LEGALWORK_DEV_MODE: "0", LEGALWORK_ELECTRON_USERDATA: dirs.userdata,
  LEGALWORK_PROJECT_DATA_DIR: join(dirs.home, "Projects"), LEGALWORK_DATA_DIR: dirs.runtime, LEGALWORK_SERVER_CONFIG: join(dirs.runtime, "server.json"), LEGALWORK_RUNTIME_DB: join(dirs.runtime, "runtime.db"),
  OPENCODE_DB: join(dirs.runtime, "opencode.db"), LEGALWORK_WORKSPACES: JSON.stringify(clientPaths), LEGALWORK_WORD_ADDIN: "0",
  ...(mirrorBase ? { LEGALWORK_GITHUB_API_BASE: `${mirrorBase}/api`, LEGALWORK_GITHUB_RAW_BASE: `${mirrorBase}/raw` } : {}),
};
const launchArgs = process.platform === "darwin" ? ["--use-mock-keychain"] : process.platform === "linux" ? ["--no-sandbox"] : [];
let output = "";
const capture = (chunk) => { output = (output + chunk).slice(-200_000); };
const job = windows ? await (await import("./windows.mjs")).launchWindows(root, executable, env, capture) : null;
const child = job?.app ?? spawn(executable, launchArgs, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
if (!job) {
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
}
const bundleRoot = process.platform === "darwin" ? executable.replace(/\/Contents\/MacOS\/[^/]+$/, "") : dirname(executable);
const processTable = () => parseProcessTable(execFileSync("ps", ["-Ao", "pid=,ppid=,command="],
  { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }));
log(`started pid=${child.pid}, ${clientPaths.length} synthetic clients`);

let phase = "ready";
const requiredPhases = ["ready", "server", ...(mirror ? ["marketplace"] : []),
  ...(search ? ["search"] : []), ...(ocr ? ["layout", "recovery"] : []), "open", ...(workbook ? ["xlsx"] : []), "settle"];
const samples = [];
const workloads = {};
const intervalMs = (samplerPath || job) ? 100 : 1000;
const burstIntervalMs = (samplerPath || job) ? 20 : intervalMs;
let readFailures = 0;
let samplerFailurePhase;
const observed = new Set();
const helper = samplerPath ? spawn(samplerPath, [String(child.pid)], { stdio: ["pipe", "pipe", "inherit"], env: {} }) : null;
const lines = helper ? createInterface({ input: helper.stdout })[Symbol.asyncIterator]() : null;
helper?.on("error", () => { readFailures++; });
helper?.stdin.on("error", () => { /* An incomplete response fails the measurement. */ });
async function readTree() {
  if (job) return job.readTree();
  if (!helper) {
    const rows = selectTree(processTable(), child.pid, [root]);
    return { rows, footprints: measureFootprints(rows.map(row => row.pid)) };
  }
  if (!helper.stdin.writable) throw new Error("Footprint helper unavailable");
  helper.stdin.write("?");
  const buffer = [];
  for (;;) {
    const { done, value } = await lines.next();
    if (done || buffer.length > 4096) throw new Error("Missing footprint response");
    if (!value) return parseFootprints(buffer.join("\n"));
    buffer.push(value);
  }
}
let inFlight;
async function measure() {
  const started = phase;
  const timeout = setTimeout(() => helper?.kill("SIGKILL"), 5000);
  try {
    const { rows, footprints, unlisted } = await readTree();
    for (const row of rows) observed.add(row.pid);
    samples.push(treeSample(rows, footprints, child.pid, started, seconds(), unlisted));
  } catch (error) {
    readFailures++;
    if (job && !samplerFailurePhase) {
      clearInterval(sampler);
      samplerFailurePhase = started;
      log(`Windows measurement failed during ${started}: ${error.message}`);
    }
  } finally { clearTimeout(timeout); inFlight = undefined; }
}
function poll() {
  if (samplerFailurePhase) return;
  if (samples.length + readFailures >= 100_000) { readFailures++; clearInterval(sampler); return; }
  return inFlight ??= measure();
}
async function sample() {
  await poll();
  if (samplerFailurePhase) throw new Error("Windows memory measurement unavailable");
}
let sampler = setInterval(poll, intervalMs);
function setSamplingInterval(ms) {
  clearInterval(sampler);
  if (!samplerFailurePhase) sampler = setInterval(poll, ms);
}
const userFile = (name) => JSON.parse(readFileSync(join(dirs.userdata, name), "utf8"));
async function waitFor(label, budgetMs, probe) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`application exited before ${label}`);
    if (samplerFailurePhase) throw new Error("Windows memory measurement unavailable");
    const value = await probe().catch(() => null);
    if (value) return value;
    await delay(500);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const openedClients = new Set();
let successfulVisits = 0;
let failure = null;
try {
  await sample();
  const discovery = await waitFor("UI readiness", 180_000, async () => {
    const value = userFile("legalwork-ui-control.json");
    const snapshot = await fetch(`${value.baseUrl}/snapshot`, { headers: { authorization: `Bearer ${value.token}` }, signal: AbortSignal.timeout(10_000) });
    return snapshot.ok && (await snapshot.json()).ok ? value : null;
  });
  log(`UI ready (${discovery.baseUrl})`);
  await sample();
  phase = "server";
  await sample();
  const server = await waitFor("embedded server", 120_000, async () => {
    const tokens = Object.values(userFile("legalwork-server-tokens.json").workspaces)[0];
    for (const port of Object.values(userFile("legalwork-server-state.json").workspacePorts)) {
      const response = await fetch(`http://127.0.0.1:${port}/workspaces`, { headers: { authorization: `Bearer ${tokens.clientToken}` }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
      if (response?.ok) return { base: `http://127.0.0.1:${port}`, client: tokens.clientToken, host: tokens.hostToken, list: await response.json() };
    }
    return null;
  });

  if (options.rustFront) {
    // Use the front paired with this profile's listener. A direct Node fallback
    // must not certify a Rust package.
    server.base = await waitFor("Rust front", 30_000, async () => {
      const pairs = output.matchAll(/\[lawoss-rust\] front (http:\/\/127\.0\.0\.1:\d+) -> (http:\/\/127\.0\.0\.1:\d+)/g);
      const base = [...pairs].filter(match => match[2] === server.base).at(-1)?.[1];
      if (!base) return null;
      const response = await fetch(base + "/lawoss/rust/health", { signal: AbortSignal.timeout(3000), redirect: "error" });
      const health = await response.json();
      return response.ok && response.headers.get("x-lawoss-served-by") === "rust" && health.ok === true
        && health.server === "lawoss-server" && new URL(health.upstream).origin === server.base ? base : null;
    });
    const proxied = await fetch(server.base + "/workspaces", {
      headers: { authorization: `Bearer ${server.client}` }, signal: AbortSignal.timeout(10_000), redirect: "error",
    });
    if (!proxied.ok || proxied.headers.get("x-lawoss-served-by") !== "node") throw new Error("Missing proxied workspace response");
    server.list = await proxied.json();
    workloads.rustFront = true;
    log("verified Rust health and authenticated Node proxy");
  }
  await sample();
  if (mirrorBase) {
    phase = "marketplace";
    const snapshot = JSON.parse(readFileSync(join(repoRoot, "apps/app/src/lawoss/domains/marketplace/marketplace-snapshot.json"), "utf8"));
    const bundle = snapshot.bundles.find((candidate) => candidate.id === options.bundle);
    if (!bundle) throw new Error(`unknown Marketplace bundle ${options.bundle}`);
    for (const name of bundle.plugins) {
      const plugin = snapshot.plugins.find((candidate) => candidate.name === name);
      const response = await fetch(`${server.base}/lawoss/marketplace/plugins`, {
        method: "POST", headers: { "x-legalwork-host-token": server.host, "content-type": "application/json" },
        body: JSON.stringify({ url: `https://github.com/${snapshot.repository}/tree/${options.marketplaceRef || plugin.ref}/${plugin.path}` }), signal: AbortSignal.timeout(300_000),
      });
      const body = await response.text();
      if (!response.ok || !body.includes("\"installed\"")) throw new Error(`Marketplace install ${name} failed: ${response.status} ${body.slice(0, 300)}`);
      await sample();
      log(`installed ${name}`);
    }
  }

  const workspace = server.list.items.find(item => item.path === home);
  if ((search || ocr) && !workspace) throw new Error("Missing registered synthetic home");
  if (search) {
    phase = "search";
    await sample();
    workloads.search = await search.runSearch(server, workspace);
    await sample();
    log(`search medians ${workloads.search.hit.medianMs} ms hit, ${workloads.search.miss.medianMs} ms miss`);
  }
  if (ocr) {
    phase = "layout";
    // Native inference can release several hundred MiB in a fraction of a second.
    setSamplingInterval(burstIntervalMs);
    await sample();
    workloads.layout = await ocr.runOcr(server, workspace, input);
    await sample();
    setSamplingInterval(intervalMs);
    log(`OCR and layout ${workloads.layout.totalMs} ms, ${workloads.layout.layoutRegions} layout regions`);
    for (const kind of ["layout", "ocr"]) {
      if (!samples.some(item => item.phase === phase && item.rootPresent && !item.missing && item.byKind[kind])) throw new Error(`No ${kind} worker measured`);
    }
    phase = "recovery";
    await waitFor("model workers to exit", 60_000, async () => {
      await sample();
      const last = samples.at(-1);
      return last?.phase === phase && !last.missing && last.rootPresent && !last.byKind.ocr && !last.byKind.layout;
    });
    workloads.layout.recoveredMb = Math.ceil(samples.at(-1).totalMb);
  }

  phase = "open";
  // Otvorenie klienta = rovnaká požiadavka ako okno chatu (zoznam príkazov spustí jeho MCP).
  const visits = planClientVisits(server.list.items, clientPaths, options.clients, options.open);
  for (const id of visits) {
    const started = Date.now();
    const response = await fetch(`${server.base}/workspace/${id}/opencode/command`, { headers: { authorization: `Bearer ${server.client}` }, signal: AbortSignal.timeout(600_000) });
    await response.arrayBuffer();
    await sample();
    log(`opened client ${id}: HTTP ${response.status} in ${Date.now() - started} ms`);
    if (!response.ok) throw new Error(`opening client ${id} failed with HTTP ${response.status}`);
    openedClients.add(id);
    successfulVisits++;
    await delay(options.openEvery * 1000);
  }
  if (workbook) {
    phase = "xlsx";
    // Workbook canvases can briefly overlap when the editor moves into view.
    // Keep measuring at the faster rate through the settling period.
    setSamplingInterval(burstIntervalMs);
    await sample();
    workloads.xlsx = await workbook.openWorkbook({
      server, discovery, pid: child.pid, userData: dirs.userdata, sourceSha256: workbookHash,
      workspace: server.list.items.find(item => item.path === clientPaths[0]), projectId: workspaceId(clientPaths[0]),
    });
    await sample();
    log(`active workbook ${workloads.xlsx.openMs} ms`);
  }
  phase = "settle";
  await delay(options.settle * 1000);
  if (child.exitCode !== null || child.signalCode !== null) throw new Error("Application exited during scenario");
  await sample();
  if (options.rustFront && !samples.some(row => row.rootPresent && !row.missing && row.byKind.rust > 0)) {
    throw new Error("Missing Rust process footprint");
  }
  if (mirrorBase && !samples.some(row => row.phase === "open" && row.rootPresent && !row.missing && row.byKind.mcp > 0)) {
    throw new Error("No running Marketplace connector measured during visits");
  }
  phase = "done";
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
  log(`scenario failed in phase ${phase}: ${failure}`);
}

// --- ukončenie, siroty, výsledok ---------------------------------------------
clearInterval(sampler);
await inFlight;
async function shutdownPosix() {
  helper?.stdin.end();
  try { child.kill("SIGTERM"); } catch { /* gone */ }
  for (let waited = 0; waited < 30_000 && child.exitCode === null && child.signalCode === null; waited += 200) await delay(200);
  await delay(5000);
  // Never target another copy of this app or the shell that invoked the runner.
  return processTable().filter(row => row.pid !== process.pid &&
    (row.command.includes(root) || (observed.has(row.pid) && row.command.startsWith(bundleRoot + "/"))));
}
let orphans = [];
try {
  orphans = job ? await job.shutdown() : await shutdownPosix();
} catch (error) {
  failure ??= "Unverified shutdown";
  phase = "shutdown";
  log("shutdown failed: " + error.message);
}
const shutdown = {
  rootExited: child.exitCode !== null || child.signalCode !== null, exitCode: child.exitCode, signal: child.signalCode,
  forcedCleanupLogged: output.includes("[shutdown] Graceful shutdown exceeded"), remainingByKind: {},
};
for (const row of orphans) {
  const kind = row.pid === child.pid ? "main" : processKind(row.command);
  shutdown.remainingByKind[kind] = (shutdown.remainingByKind[kind] ?? 0) + 1;
}
if (!job) for (const orphan of orphans) { try { process.kill(orphan.pid, "SIGKILL"); } catch { /* gone */ } }
mirror?.close();
await git?.close();

const metric = windows ? "privateWorkingSet" : process.platform === "darwin" ? "physicalFootprint" : "pss";
const result = { metric, ...summarize(samples, options.budgetMb, requiredPhases), workloads, readFailures, intervalMs, layoutIntervalMs: burstIntervalMs, workbookIntervalMs: burstIntervalMs, shutdown, orphansAfterQuit: orphans.length,
  scenario: { clients: clientPaths.length, bundle: mirrorBase ? options.bundle : null, opened: openedClients.size, requested: options.open, successfulVisits, platform: `${process.platform}-${process.arch}`,
    openEverySeconds: options.openEvery, settleSeconds: options.settle, search: options.search, layout: !!options.ocrModels, xlsx: options.xlsx },
  // Bez surových chýb, ciest, tokenov a tiel odpovedí.
  failedPhase: samplerFailurePhase ?? (failure ? phase : null) };
if (windows) {
  result.coverageVerified = windowsCoverage(samples);
  if (!result.coverageVerified || !result.peakBytes || result.peakBytes >= 2_000_000_000) result.withinBudget = false;
}
if (successfulVisits !== options.open + 1 || openedClients.size !== options.open || failure || readFailures || !cleanExit(shutdown, orphans.length)) result.withinBudget = false;
mkdirSync(options.out, { recursive: true });
writeFileSync(join(options.out, "memory-budget.json"), JSON.stringify({ result, samples }, null, 2));
writeFileSync(join(options.out, "app-output.log"), output);
const peakLabel = result.samples ? `**${result.peakMb} MiB** (t=${result.peakAtSeconds}s)` : "bez vzoriek";
const summaryLines = [
  windows ? "### Rozpočet RAM pod 2 GB (#367)" : `### Rozpočet RAM ${options.budgetMb} MiB (#367)`, "",
  ...(windows ? [`Windows ${process.arch} · private working set · ${result.peakBytes} B (limit < 2 000 000 000 B)`, ""] : []),
  ...(result.coverageVerified === false ? ["Neúplné meranie na začiatku, na konci alebo v špičke, chýbajúci hlavný proces alebo menej ako 99 % úplných vzoriek."] : []),
  result.withinBudget ? "**Meranie prešlo.**" : "**Meranie neprešlo.**",
  ...(!shutdown.rootExited ? ["Ukončenie hlavného procesu sa v časovom limite nepotvrdilo."] : []),
  ...(shutdown.rootExited && shutdown.exitCode !== 0 ? [`Neočakávané ukončenie aplikácie (${shutdown.signal ?? shutdown.exitCode}).`] : []),
  ...(shutdown.forcedCleanupLogged ? ["Aplikácia pri ukončení prekročila vlastnú lehotu a spustila nútené ukončenie procesov."] : []),
  "",
  `| Scenár | Procesov (max) | Medián | p95 | Špička | Siroty |`, `|---|---|---|---|---|---|`,
  `| ${result.scenario.clients} klientov, ${result.scenario.bundle ?? "bez Marketplace"}, ${openedClients.size}/${options.open} klientov, ${successfulVisits} návštev | ${result.maxProcesses} | ${result.medianMb} MiB | ${result.p95Mb} MiB | ${peakLabel} | ${result.orphansAfterQuit} |`,
  "", `Špička podľa druhu procesu: ${Object.entries(result.peakByKind).map(([kind, mb]) => `${kind} ${mb} MiB`).join(", ")}`,
  `Platné merania: ${result.samples}, neúplné: ${result.incompleteSamples}, chyby čítania: ${readFailures}, najdlhšia medzera: ${result.maxGapSeconds} s.`,
  ...(workloads.search ? [`Hľadanie v 1 000 stranách, medián s nálezom ${workloads.search.hit.medianMs} ms a bez nálezu ${workloads.search.miss.medianMs} ms.`] : []),
  ...(workloads.layout ? [`OCR a rozloženie ${workloads.layout.totalMs} ms. Po uvoľnení modelov ${workloads.layout.recoveredMb ?? "?"} MiB.`] : []),
  ...(workloads.xlsx ? [`Otvorenie hárka so 150 000 pridanými bunkami trvalo ${workloads.xlsx.openMs} ms.`] : []),
  ...(result.missingPhases.length ? [`Chýbajú merania: ${result.missingPhases.join(", ")}`] : []),
  ...(failure ? ["", `**Scenár zlyhal vo fáze \`${phase}\`** (podrobnosti v logu kroku).`] : []), "",
];
writeFileSync(join(options.out, "summary.md"), summaryLines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, summaryLines.join("\n"), { flag: "a" });
process.stdout.write(summaryLines.join("\n"));
if (!result.withinBudget) process.exitCode = 1;
