// One forced OCR + layout run for a disposable packaged-app profile.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { layoutModelAsset, prepareLayoutModel, prepareSmallModel, smallModelAssets } from "../../apps/server/src/ocr/models.ts";

const source = "02_OKF_kancelaria/Klienti/C001-syn-tatran-automatika-s-r-o/Spisy/M001-uhrada-dodavok-riadiacich-jednotiek/01_Podklady/IN-011/fotografia.png";
const sourceHash = "1ddb9c76e41f03d76ac8a63c5ecc12e3c4b2465942dce99567a5538075c06f79";
const small = "pp-ocrv6-small", layout = "pp-doclayout-v3-onnx";
const hash = data => createHash("sha256").update(data).digest("hex");
const round = value => Math.round(value * 100) / 100;
async function verifyImage(path) {
  assert.equal((await stat(path)).size, 29510);
  assert.equal(hash(await readFile(path)), sourceHash);
}

// Copy only the pinned inputs into this run's private cache. The production model
// preparers validate the hashes, derive the dictionary and write their own manifest.
export async function stageOcr(runtime, dataset, cache) {
  const input = join(dataset, source);
  await verifyImage(input);
  const root = join(runtime, "ocr");
  const models = join(root, "models");
  const copy = async (directory, file, asset) => {
    const path = join(cache, file);
    const info = await stat(path);
    assert(info.isFile() && info.size === asset.bytes, "Invalid local model");
    await mkdir(join(models, directory), { recursive: true, mode: 0o700 });
    await copyFile(path, join(models, directory, asset.name), constants.COPYFILE_EXCL);
  };
  for (const asset of smallModelAssets) await copy(small, asset.name, asset);
  await copy(layout, join("layout", layoutModelAsset.name), layoutModelAsset);
  const offline = async () => { throw new Error("Missing or invalid local model. Downloads disabled."); };
  const signal = AbortSignal.timeout(60_000);
  await prepareSmallModel(models, signal, offline);
  await prepareLayoutModel(models, signal, offline);
  const put = (path, data) => writeFile(join(root, path), data, { mode: 0o600, flag: "wx" });
  await put(small + ".ready", "1\n");
  await put("settings.json", JSON.stringify({ version: 1, defaultEngineId: "local-fast",
    engines: [{ id: "local-fast", label: "Fast · Local", kind: "local", model: small }] }));
  await put("lawoss-ocr.json", JSON.stringify({ version: 1, enabled: true }));
  return input;
}

export async function runOcr(server, workspace, input) {
  const base = new URL(server.base);
  assert(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname), "Local fixture server required");
  const request = async (path, body, host = false) => {
    const headers = host ? { "x-legalwork-host-token": server.host } : { authorization: "Bearer " + server.client };
    if (body) headers["content-type"] = "application/json";
    const response = await fetch(new URL(path, base), { method: body ? "POST" : "GET", headers,
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000), redirect: "error" });
    if (!response.ok) throw new Error("OCR HTTP " + response.status + " at " + (host ? "settings" : body ? "start" : "read"));
    return response.json();
  };
  const state = await request("/lawoss/ocr", undefined, true);
  const settings = state.settings;
  assert(state.enabled && !settings.installation && settings.defaultEngineId === "local-fast", "Isolated OCR settings not active");
  assert(settings.engines.length === 1 && settings.engines.some(e =>
    e.id === "local-fast" && e.kind === "local" && e.model === small && e.status === "ready"), "Local OCR unavailable");
  assert(settings.layout.model === layout && settings.layout.status === "ready", "Local layout unavailable");
  const file = "layout-test-" + randomUUID() + ".png";
  const target = join(workspace.path, file);
  await copyFile(input, target, constants.COPYFILE_EXCL);
  await verifyImage(target);
  const route = "/workspace/" + encodeURIComponent(workspace.id) + "/document-preparations";
  const start = performance.now();
  let job = await request(route, { files: [file], force: true, ocr: "always", layout: true });
  const acceptedMs = round(performance.now() - start);
  const id = job.id;
  assert(id && !job.noticeCode && job.engine.execution === "local" && job.engine.model === small, "Expected local OCR without download");
  let polls = 0;
  while (job.status === "queued" || job.status === "running") {
    assert(performance.now() - start < 300_000, "Preparation timed out");
    await sleep(100);
    job = await request(route + "/" + encodeURIComponent(id));
    polls++;
    assert(job.id === id && !job.noticeCode, "Preparation changed or attempted a download");
  }
  const preparedMs = round(performance.now() - start);
  assert(["complete", "needs-review"].includes(job.status) && job.documents.length === 1, "Preparation failed");
  const entry = job.documents[0];
  assert(entry.file === file && entry.status === job.status && entry.completedPages === 1 && entry.pageCount === 1 && entry.preparationPath,
    "OCR preparation has no verified page");
  const doc = await request(route + "/document?" + new URLSearchParams({ file, preparationPath: entry.preparationPath, page: "1" }));
  const totalMs = round(performance.now() - start);
  assert(doc.file === file && doc.sourceSha256 === sourceHash && doc.pageCount === 1 && doc.pages.length === 1, "Source mismatch");
  assert(doc.engine.execution === "local" && doc.engine.model === small && doc.layoutFingerprint.includes(layoutModelAsset.sha256), "Model mismatch");
  const [page] = doc.pages;
  const { ocr, structure } = page;
  assert(page.page === 1 && page.width === 1400 && page.height === 1000 && page.status === doc.status && doc.status === entry.status, "Wrong page coverage");
  assert(ocr && ocr.text.trim().length && ocr.regions.length && !ocr.truncated, "Missing OCR");
  assert(structure && structure.model === layout && ["complete", "partial"].includes(structure.status), "Layout unavailable");
  const regions = structure.regions.filter(r => r.source === "layout" || r.source === "layout+ocr");
  assert(regions.length > 0 && !structure.issues.includes("layout-regions-unavailable"), "No real layout detections");
  await verifyImage(target);
  // Exclude generated IDs, absolute paths and run timings. Include all text, geometry, scores and order.
  const digest = hash(JSON.stringify({ version: doc.version, sourceHash, engine: doc.engine, layoutFingerprint: doc.layoutFingerprint,
    pageCount: doc.pageCount, pages: doc.pages, relations: doc.relations, status: doc.status }));
  return { acceptedMs, preparedMs, totalMs, polls, digest, textDigest: hash(ocr.text), layoutDigest: hash(JSON.stringify(structure)),
    status: doc.status, pages: doc.pageCount, layoutStatus: structure.status, layoutIssues: structure.issues.length,
    textCharacters: ocr.text.length, ocrRegions: ocr.regions.length, layoutRegions: regions.length,
    linkedRegions: regions.filter(r => r.source === "layout+ocr").length, tables: structure.tables.length,
    sourceHashVerified: true, modelHashesVerified: true, local: true };
}
