// Run after build:electron. Exercise the selected binary, including teardown with a pending directory change.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { prepareNativeEngineFiles, verifyNativeEngineFiles } from "./engine-identity.mjs";
import { syntheticRuntimeEnvironment } from "./engine-runtime-smoke.mjs";

const { values } = parseArgs({ options: { cycles: { type: "string", default: "12" }, baseline: { type: "boolean" } } });
const cycles = Number(values.cycles);
assert.ok(Number.isInteger(cycles) && cycles >= 1 && cycles <= 64);
const resourcesDir = fileURLToPath(new URL("../../../../apps/desktop/resources/", import.meta.url));

function readLines(stream, observe) {
  let tail = "";
  stream.setEncoding("utf8").on("data", chunk => {
    const lines = (tail + chunk).split(/\r?\n/);
    tail = lines.pop().slice(-8192);
    for (const line of lines) observe(line);
  });
}

async function until(probe, signal, message, timeout = 20_000) {
  const end = performance.now() + timeout;
  do {
    signal.throwIfAborted();
    const result = await probe();
    if (result) return result;
    await delay(50, undefined, { signal });
  } while (performance.now() < end);
  throw new Error(message);
}

async function exercise(prepared, profile, directory, skills, count) {
  const password = randomUUID();
  const env = {
    ...syntheticRuntimeEnvironment(profile),
    OPENCODE_TEST_HOME: profile, OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_SHARE: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_FFF: "true", OPENCODE_CONFIG_PROJECT_STOP: "[]",
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ update: "disable", plugins: ["-opencode.config.compatibility"], skills: [skills] }),
  };
  const child = spawn(prepared.path, ["serve", "--stdio", "--print-logs", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: profile, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const lifetime = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(240_000)]);
  let endpoint, backend, starts = 0, stops = 0;
  readLines(child.stdout, line => {
    if (!line.startsWith("{")) return;
    try {
      const url = new URL(JSON.parse(line).url);
      if (url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port) endpoint = url.origin;
    } catch { /* Only a parseable loopback listener can pass readiness. */ }
  });
  readLines(child.stderr, line => {
    if (!line.includes("lawoss-probe-skills") || !line.includes("type=directory")) return;
    if (line.includes("watcher stopped")) stops++;
    if (line.includes("watcher started")) {
      backend = line.match(/\bbackend=([\w-]+)/)?.[1];
      starts++;
    }
  });
  const closed = new Promise(resolve => child.once("close", (code, exitSignal) => resolve({ code, exitSignal })));
  child.once("exit", code => lifetime.abort(new Error("Engine exited during disposal smoke with code " + code)));
  child.once("error", error => lifetime.abort(error));
  child.stdin.on("error", error => lifetime.abort(error));
  const skill = join(skills, "nested", "disposal");
  const save = description => writeFile(join(skill, "SKILL.md"), "---\nname: disposal\ndescription: " + description + "\n---\nSynthetic\n");
  const authorization = "Basic " + Buffer.from("opencode:" + password).toString("base64");
  async function request(route, scoped = false, method = "GET") {
    const url = new URL("/api/" + route, endpoint);
    if (scoped) url.searchParams.set("location[directory]", directory);
    const response = await fetch(url, { method, headers: { authorization }, redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]) });
    const body = await response.text();
    assert.equal(response.status, method === "DELETE" ? 204 : 200, method + " " + route + " returned " + response.status);
    if (body && route !== "model") return JSON.parse(body);
  }
  async function identity() {
    const info = await request("info");
    assert.equal(info.pid, child.pid);
    assert.equal(info.version, prepared.version);
  }
  async function description() {
    const response = await request("skill", true);
    return response.data.find(item => item.id === "disposal")?.description;
  }
  try {
    await until(() => endpoint, signal, "Engine did not announce its listener", 60_000);
    await identity();
    for (let cycle = 1; cycle <= count; cycle++) {
      const initial = "before-" + cycle, changed = "after-" + cycle;
      const previous = starts;
      await save(initial);
      await request("model", true);
      await until(() => starts > previous, signal, "Missing recursive directory watch");
      assert.equal(await description(), initial);
      if (cycle === 1) console.log("Live directory backend", backend, "engine", prepared.expectedHash);
      if (process.platform === "win32") assert.equal(backend, values.baseline ? "windows" : "node-recursive");

      // The skill plugin debounces and replaces its subscription on refresh.
      // Require a live nested update and its replacement watch before evicting.
      const firstWatch = starts;
      await save(changed);
      await until(async () => starts > firstWatch && await description() === changed, signal, "No live nested skill refresh");
      const active = starts;
      const pending = join(skill, "pending.txt");
      await writeFile(pending, "before");
      const results = await Promise.allSettled([
        request("debug/location", true, "DELETE"),
        writeFile(pending, "during"),
      ]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
      assert.deepEqual(await request("debug/location"), []);
      await until(() => stops >= active, signal, "Disposed location retained its directory watch");
      await identity();
    }
    signal.throwIfAborted();
  } finally {
    child.stdin.end();
    const terminate = setTimeout(() => child.kill("SIGKILL"), 15_000);
    try {
      const result = await Promise.race([closed, delay(20_000, undefined, { ref: false })]);
      assert.ok(result, "Engine failed to close its owned pipes");
      assert.equal(result.code, 0, "Engine exited with " + (result.code ?? result.exitSignal));
    } finally { clearTimeout(terminate); }
  }
}

const root = await mkdtemp(join(await realpath(tmpdir()), "lawoss-dispose-"));
const profile = join(root, "profile"), directory = join(root, "workspace");
const skills = join(directory, "lawoss-probe-skills");
try {
  await mkdir(join(profile, "tmp"), { recursive: true });
  await mkdir(join(skills, "nested", "disposal"), { recursive: true });
  const prepared = await prepareNativeEngineFiles({ resourcesDir, profileDir: profile });
  await exercise(prepared, profile, directory, skills, 1);
  await verifyNativeEngineFiles(prepared, prepared.path);
  await exercise(prepared, profile, directory, skills, cycles);
  console.log("PASS engine relaunch and", cycles, "live watch, refresh, disposal and health cycles");
} finally {
  await rm(root, { recursive: true, force: true });
}
