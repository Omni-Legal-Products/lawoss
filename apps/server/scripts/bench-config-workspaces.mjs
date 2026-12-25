// Pass the base and candidate config.ts modules to Bun, or their bundled .mjs files to Node.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const files = process.argv.slice(2);
if (files.length !== 2) throw new Error("Expected base and candidate config modules.");
const versions = await Promise.all(files.map(file => import(pathToFileURL(resolve(file)).href)));
delete process.env.LEGALWORK_WORKSPACES;

async function measure(configPath, count, mode) {
  const workspaces = Array.from({ length: count }, (_, i) => ({
    id: "ws_" + i, name: "Synthetic " + i, path: resolve("clients", String(i).padStart(6, "0")),
    appFiles: "outside", workspaceType: "local",
  }));
  const paths = workspaces.map(w => w.path);
  const requested = mode === "none" ? [] : mode === "first" ? paths.slice(0, 1) : mode === "last" ? paths.slice(-1) : paths;
  const argv = ["--config", configPath, "--token", "synthetic", "--host-token", "synthetic-host",
    ...requested.flatMap(path => ["--workspace", path])];
  await writeFile(configPath, JSON.stringify({ workspaces, authorizedRoots: paths }, null, 2));
  const trials = [[], []];
  for (let i = 0; i < 9; i++) {
    const results = [];
    for (const k of (i % 2 ? [1, 0] : [0, 1])) {
      const version = versions[k];
      const start = performance.now();
      const { startedAt, ...actual } = await version.resolveServerConfig(version.parseCliArgs(argv));
      const elapsed = performance.now() - start;
      if (i >= 2) trials[k].push(elapsed);
      assert.deepEqual(actual.workspaces.map(w => w.path), requested.length ? requested : paths);
      results.push(actual);
    }
    assert.deepEqual(results[0], results[1]);
  }
  const [beforeMs, afterMs] = trials.map(list => list.toSorted((a, b) => a - b)[3]);
  console.log(JSON.stringify({ count, mode, beforeMs, afterMs, ratio: beforeMs / afterMs, trials }));
}

const dir = await mkdtemp(join(tmpdir(), "server-config-bench-"));
try {
  const configPath = join(dir, "server.json");
  for (const count of [1, 24, 100, 500, 1000]) await measure(configPath, count, "all");
  for (const mode of ["none", "first", "last", "all"]) await measure(configPath, 2500, mode);
} finally {
  await rm(dir, { recursive: true, force: true });
}
