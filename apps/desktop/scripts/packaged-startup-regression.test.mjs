import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { opencodeEngineSelection } from "@legalwork/opencode-release/selection";
import { HOST_MODULES } from "../../server/scripts/host-modules.mjs";
const opencodeRelease = createRequire(import.meta.url)("@legalwork/opencode-release/release.json");
const regression = fileURLToPath(new URL("./packaged-startup-regression.mjs", import.meta.url));

// Od upstream v0.2.9 (#287) skript najprv overí importy servera v app.asar vedľa spustiteľného
// súboru. Syntetické appky dostanú prázdny platný archív na tom istom mieste.
async function packagedArchiveFor(target) {
  const resources = path.resolve(path.dirname(target), process.platform === "darwin" ? "../Resources" : "resources");
  const source = await mkdtemp(path.join(tmpdir(), "packaged-archive-src-"));
  await writeFile(path.join(source, "package.json"), "{}");
  // LAWOSS v0.3.26: skript overuje aj moduly servera, ktoré desktop načíta podľa cesty (HOST_MODULES), a koffi
  // pre vrstvu Windows API. Syntetický archív ich dostane ako prázdne moduly.
  for (const module of HOST_MODULES) {
    await mkdir(path.dirname(path.join(source, "server", "dist", module)), { recursive: true });
    await writeFile(path.join(source, "server", "dist", module), "");
  }
  await mkdir(path.join(source, "node_modules", "koffi"), { recursive: true });
  await writeFile(path.join(source, "node_modules", "koffi", "package.json"), "{}");
  await mkdir(resources, { recursive: true });
  // @electron/asar je závislosť electron-builderu, rovnako ako v check-packaged-server-imports.mjs.
  const require = createRequire(import.meta.url);
  const libRequire = createRequire(createRequire(require.resolve("electron-builder")).resolve("app-builder-lib"));
  await libRequire("@electron/asar").createPackage(source, path.join(resources, "app.asar"));
  await rm(source, { recursive: true, force: true });
  // Skript overí aj pribalené OpenCode SDK (packaged-opencode-sdk.cjs). Engine v2 (upstream v0.3.0) dodáva
  // @opencode/plugin a effect sám; balík má len vyhlásenie hostiteľského runtime a žiadne node_modules.
  await mkdir(path.join(resources, "opencode-sdk"), { recursive: true });
  await writeFile(path.join(resources, "opencode-sdk", "package.json"), JSON.stringify({
    opencode: { version: opencodeRelease.version, runtime: "released-cli", providedModules: ["@opencode/plugin", "effect"] },
  }));
}

function killIfRunning(pid) {
  try { process.kill(pid, "SIGKILL"); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
}

test("packaged startup cleanup preserves an early exit diagnostic after close already fired", {
  timeout: 15_000,
  skip: process.platform === "win32" ? "vyžaduje syntetický archív vedľa spustiteľného súboru" : false,
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "packaged-early-exit-test-"));
  await mkdir(path.join(directory, "app"));
  const fixture = path.join(directory, "app", "early-exit.mjs");
  const profileFile = path.join(directory, "profile.txt");
  await writeFile(fixture, `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(process.env.CLEANUP_TEST_PROFILE_FILE, process.env.LEGALWORK_ELECTRON_USERDATA);
console.error("synthetic early exit");
process.exit(42);
`);
  await chmod(fixture, 0o755);
  // Windows cannot execute a shebang fixture. Node without arguments and with
  // ignored stdin is an equally inert executable that exits immediately with 0.
  const target = process.platform === "win32" ? process.execPath : fixture;
  await packagedArchiveFor(target);
  const runner = spawn(process.execPath, [regression, target], {
    detached: process.platform !== "win32",
    env: { ...process.env, CLEANUP_TEST_PROFILE_FILE: profileFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "", deadline;
  runner.stdout.on("data", chunk => { output += chunk; });
  runner.stderr.on("data", chunk => { output += chunk; });
  try {
    const result = await Promise.race([
      new Promise((resolve, reject) => {
        runner.once("error", reject);
        runner.once("close", (code, signal) => resolve({ code, signal }));
      }),
      new Promise(resolve => { deadline = setTimeout(() => resolve({ timedOut: true }), 10_000); }),
    ]);
    assert.equal(result.timedOut, undefined, output);
    assert.equal(result.code, 1, `Preserve the startup error, not exit 13 from an unsettled await.\n${output}`);
    assert.match(output, new RegExp(`Packaged app exited early: ${process.platform === "win32" ? 0 : 42}`));
    assert.doesNotMatch(output, /unsettled top-level await/);
    if (process.platform !== "win32") {
      assert.match(output, /synthetic early exit/);
      // Upstream v0.3.0 ponechá profil neúspešného štartu na kontrolu; test ho zmaže vo finally.
      const userData = await readFile(profileFile, "utf8");
      assert.ok(output.includes(`Preserved failed startup profile: ${path.dirname(userData)}`), output);
      assert.equal((await stat(path.dirname(userData))).isDirectory(), true);
    }
  } finally {
    clearTimeout(deadline);
    killIfRunning(process.platform === "win32" ? runner.pid : -runner.pid);
    runner.stdout.destroy(); runner.stderr.destroy();
    // Also remove leaked synthetic profiles when checking the pre-fix runner.
    const userData = await readFile(profileFile, "utf8").catch(() => "");
    if (userData) await rm(path.dirname(userData), { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  }
});

test("packaged startup isolates the macOS keychain and terminates descendants holding output pipes open", {
  skip: process.platform === "win32" ? "POSIX process-group regression" : false,
  timeout: 20_000,
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "packaged-cleanup-test-"));
  await mkdir(path.join(directory, "app"));
  const fixture = path.join(directory, "app", "fake-app.mjs");
  const pidFile = path.join(directory, "descendant.pid");
  await writeFile(fixture, `#!${process.execPath}
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
assert.equal(process.argv.includes("--use-mock-keychain"), ${process.platform === "darwin"}, "isolated macOS package tests must not enter the host keychain");
const orphan = spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'], { stdio: ["ignore", "inherit", "inherit"] });
writeFileSync(process.env.CLEANUP_TEST_PID_FILE, String(orphan.pid));
// Upstream v0.3.0 overí aj server a engine zabalenej appky; fixture odpovedá syntetickými trasami.
// LAWOSS v0.3.26: skript overí aj, že natívny engine používa registrovaný domov (opencode.directory).
const workspace = process.env.LEGALWORK_WORKSPACES;
const key = path.resolve(workspace).replace(/\\\\/g, "/").toLowerCase();
const server = http.createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.url === "/workspaces") return response.end(JSON.stringify({ items: [{ id: "package-test", path: workspace, opencode: { directory: workspace } }] }));
  if (request.url === "/workspace/package-test/opencode/api/info") return response.end(JSON.stringify({ version: ${JSON.stringify(opencodeEngineSelection.version)} }));
  response.end(JSON.stringify({ ok: true, actions: [] }));
});
server.listen(0, "127.0.0.1", () => {
  const userData = process.env.LEGALWORK_ELECTRON_USERDATA, port = server.address().port;
  writeFileSync(path.join(userData, "legalwork-server-state.json"), JSON.stringify({ workspacePorts: { [key]: port } }));
  writeFileSync(path.join(userData, "legalwork-server-tokens.json"), JSON.stringify({ workspaces: { [key]: { clientToken: "fixture-client" } } }));
  writeFileSync(path.join(userData, "legalwork-ui-control.json"), JSON.stringify({ baseUrl: "http://127.0.0.1:" + port, token: "fixture-token" }));
  chmodSync(path.join(userData, "legalwork-ui-control.json"), 0o600);
});
`);
  await chmod(fixture, 0o755);
  await packagedArchiveFor(fixture);
  const runner = spawn(process.execPath, [regression, fixture], {
    detached: true,
    env: { ...process.env, CLEANUP_TEST_PID_FILE: pidFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  runner.stdout.on("data", chunk => { output += chunk; });
  runner.stderr.on("data", chunk => { output += chunk; });
  let deadline;
  try {
    const result = await Promise.race([
      new Promise((resolve, reject) => {
        runner.once("error", reject);
        runner.once("close", (code, signal) => resolve({ code, signal }));
      }),
      new Promise(resolve => { deadline = setTimeout(() => resolve({ timedOut: true }), 12_000); }),
    ]);
    assert.equal(result.timedOut, undefined, `Cleanup must finish after PASS instead of retaining descendant pipes.\n${output}`);
    assert.equal(result.code, 0, output);
    assert.match(output, /PASS: packaged app, renderer and actual .* engine start/);
  } finally {
    clearTimeout(deadline);
    killIfRunning(-runner.pid);
    const descendant = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (descendant) killIfRunning(descendant);
    runner.stdout.destroy();
    runner.stderr.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});
