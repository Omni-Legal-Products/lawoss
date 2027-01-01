// Run from the CI checkout. Only the numeric reports leave the temporary profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, stat } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { downloadModelAsset, layoutModelAsset, smallModelAssets } from "../../apps/server/src/ocr/models.ts";
import dataset from "../../synthetic-dataset.json" with { type: "json" };
import market from "../../apps/app/src/lawoss/domains/marketplace/marketplace-snapshot.json" with { type: "json" };

const [app, arch] = process.argv.slice(2);
assert(process.platform === "win32" && arch === process.arch && app && process.env.RUNNER_TEMP);
const run = (binary, args) => execFileSync(binary, args, { stdio: "inherit", timeout: 600_000 });
const fixtures = join(".work", "synthetic-sk");
const archive = join(fixtures, "dataset-v1.zip");
await mkdir(fixtures, { recursive: true });
if (!await stat(archive).catch(() => null)) {
  run("curl.exe", ["--fail", "--location", "--silent", "--show-error", dataset.download_url, "--output", archive]);
}
assert.equal((await stat(archive)).size, dataset.size_bytes);
const hash = createHash("sha256");
for await (const chunk of createReadStream(archive)) hash.update(chunk);
assert.equal(hash.digest("hex"), dataset.sha256);
const extracted = await mkdtemp(join(fixtures, "test-"));
// Do not extract the answer key or the long-path edge cases on Windows.
run("python", ["-c", `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    members = [name for name in z.namelist() if name.startswith(sys.argv[3] + "/02_OKF_kancelaria/")]
    if not members:
        raise ValueError("Missing office fixture")
    z.extractall(sys.argv[2], members=members)
`, archive, extracted, dataset.archive_root]);
const marketplace = join(extracted, "marketplace");
run("git", ["clone", "--no-checkout", "--quiet", "https://github.com/Omni-Legal-Products/lawoss-marketplace.git", marketplace]);
run("git", ["-C", marketplace, "cat-file", "-e", market.ref + "^{commit}"]);

// Explicitly stage only hash-pinned assets in the disposable CI directory.
const models = await mkdtemp(join(process.env.RUNNER_TEMP, "ocr-"));
await mkdir(join(models, "layout"));
for (const asset of [...smallModelAssets, layoutModelAsset]) {
  const target = join(models, asset === layoutModelAsset ? "layout" : "", asset.name);
  await downloadModelAsset(asset, target, AbortSignal.timeout(480_000));
}

const results = join(process.env.RUNNER_TEMP, "windows-ram");
const peaks = [];
console.log({ arch, processors: availableParallelism(), hostBytes: totalmem() });
for (const scenario of ["rapid-1", "rapid-2", "standard", "rapid-3", "rapid-4"]) {
  const out = join(results, scenario);
  const standard = scenario === "standard";
  console.log("Starting Windows memory scenario", scenario);
  execFileSync(process.execPath, [
    "scripts/memory-budget/run.mjs", "--app", app, "--dataset", join(extracted, dataset.archive_root),
    "--marketplace-repo", marketplace, "--clients", "10", "--open", "4", "--open-every", standard ? "40" : "2",
    "--settle", standard ? "30" : "3", "--search", "--ocr-models", models, "--xlsx",
    "--out", out,
  ], { stdio: "inherit", timeout: 900_000 });
  const { result } = JSON.parse(await readFile(join(out, "memory-budget.json"), "utf8"));
  assert.equal(result.metric, "privateWorkingSet");
  assert.equal(result.coverageVerified, true);
  assert(result.withinBudget && result.peakBytes > 0 && result.peakBytes < 2_000_000_000);
  assert(result.workloads.search && result.workloads.layout && result.workloads.xlsx);
  assert(result.phaseCounts.open && result.phaseCounts.settle && result.phaseCounts.xlsx);
  assert.equal(result.scenario.successfulVisits, 5);
  assert.equal(result.orphansAfterQuit, 0);
  peaks.push(result.peakBytes);
}
console.log("Windows private working set peaks (bytes)", peaks);
