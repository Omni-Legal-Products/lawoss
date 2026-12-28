// Optional workload for the isolated packaged-app runner. It never uses a real profile.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const file = "corpus.pdf";
const pages = 1000;
const hit = "testclausekey";
const miss = "testabsentkey";
const last = "testfinalpagekey";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const round = value => Math.round(value * 100) / 100;

export async function seedSearch(path) {
  const require = createRequire(new URL("../../apps/server/package.json", import.meta.url));
  const { PDFDocument, StandardFonts } = require("pdf-lib");
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= pages; page++) {
    const lines = Array.from({ length: 24 }, (_, line) => {
      const marker = page === pages && line === 23 ? last : "provision";
      return (hit + " " + marker + " on page " + page + " line " + line + " ").padEnd(80, "x");
    });
    document.addPage([612, 792]).drawText(lines.join("\n"), { x: 12, y: 760, font, size: 8, lineHeight: 10 });
  }
  const bytes = await document.save();
  await writeFile(join(path, file), bytes, { flag: "wx", mode: 0o600 });
  return { pages, bytes: bytes.byteLength };
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return { medianMs: round((sorted[mid - 1] + sorted[mid]) / 2), maxMs: round(sorted.at(-1)), samplesMs: samples.map(round) };
}

export async function runSearch(server, workspace) {
  const sha256 = digest(await readFile(join(workspace.path, file)));
  const url = new URL("/workspace/" + encodeURIComponent(workspace.id) + "/search/files", server.base);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Local fixture server required");
  const request = async query => {
    url.searchParams.set("q", query);
    const start = performance.now();
    const response = await fetch(url, {
      headers: { authorization: "Bearer " + server.client },
      signal: AbortSignal.timeout(30_000), redirect: "error",
    });
    assert.equal(response.status, 200, "Search HTTP status");
    const result = await response.json();
    return { result, ms: performance.now() - start };
  };
  function verify(result, query) {
    assert.equal(result.preparing, 0, "Warm search must reuse preparation");
    assert.equal(result.limited, false, "Workspace search budget exhausted");
    assert.equal(result.items.length, query === miss ? 0 : 1, "Unexpected number of matching files");
    assert(result.incomplete >= 1, "Native-only PDF coverage must remain incomplete");
    if (query === miss) return;
    const item = result.items[0];
    assert(item.workspaceId === workspace.id && item.path === file && item.kind === "files", "Wrong source identity");
    assert.equal(item.incomplete, true, "Unreviewed PDF visuals");
    for (const citation of item.sources) {
      assert(citation.hash === sha256 && citation.path === file && citation.source === "native", "Wrong evidence provenance");
      assert(Number.isInteger(citation.page) && citation.page >= 1 && citation.page <= pages, "Invalid source page");
    }
    if (query === hit) {
      assert.equal(item.sources.length, 12);
      assert.equal(item.sourcesLimited, true);
      assert.equal(item.sources[0].page, 1);
      assert(item.sources[0].quote.includes(hit), "Missing first-page match");
    } else {
      assert.equal(item.sourcesLimited, false);
      assert(item.sources.some(c => c.page === pages && c.quote.includes(last)), "Missing final-page match");
    }
  }
  const start = performance.now();
  let polls = 0;
  while (true) {
    const { result } = await request(hit);
    polls++;
    if (!result.preparing) { verify(result, hit); break; }
    assert(performance.now() - start < 120_000, "Preparation did not finish in time");
    await sleep(250);
  }
  const readyMs = round(performance.now() - start);
  verify((await request(last)).result, last);
  verify((await request(miss)).result, miss);
  const hits = [], misses = [];
  for (let pair = 0; pair < 10; pair++) {
    for (const query of pair % 2 ? [miss, hit] : [hit, miss]) {
      const { result, ms } = await request(query);
      verify(result, query);
      (query === hit ? hits : misses).push(ms);
    }
  }
  assert(digest(await readFile(join(workspace.path, file))) === sha256, "Fixture changed during workload");
  return { pages, polls, readyMs, pairs: hits.length, hit: summarize(hits), miss: summarize(misses),
    lastPageVerified: true, sourceHashVerified: true, incompleteVisualCoverage: true, citationLimitVerified: true };
}
