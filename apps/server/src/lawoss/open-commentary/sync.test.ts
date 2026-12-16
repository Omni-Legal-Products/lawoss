import { afterEach, describe, expect, test } from "bun:test";
import { gzipSync } from "fflate";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCommentaryDb } from "./db.js";
import { OpenCommentarySync } from "./sync.js";
import { extractMarkdownFromTarGz } from "./tar.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

export function buildSyntheticTarGz(entries: Array<{ name: string; content: string; typeFlag?: string }>): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const contentBytes = Buffer.from(entry.content, "utf8");
    const header = new Uint8Array(512);
    Buffer.from(entry.name.slice(0, 99), "utf8").copy(header, 0);
    Buffer.from("0000644\0", "ascii").copy(header, 100);
    Buffer.from("0000000\0", "ascii").copy(header, 108);
    Buffer.from("0000000\0", "ascii").copy(header, 116);
    Buffer.from(`${contentBytes.byteLength.toString(8).padStart(11, "0")}\0`, "ascii").copy(header, 124);
    Buffer.from("00000000000\0", "ascii").copy(header, 136);
    header.fill(32, 148, 156);
    header[156] = (entry.typeFlag ?? "0").charCodeAt(0);
    Buffer.from("ustar\0", "ascii").copy(header, 257);
    Buffer.from("00", "ascii").copy(header, 263);

    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    Buffer.from(`${checksum.toString(8).padStart(6, "0")}\0 `, "ascii").copy(header, 148);
    blocks.push(header);

    const padded = Math.ceil(contentBytes.byteLength / 512) * 512;
    const dataBlock = new Uint8Array(padded);
    dataBlock.set(contentBytes, 0);
    blocks.push(dataBlock);
  }
  blocks.push(new Uint8Array(1024));
  const totalLen = blocks.reduce((acc, b) => acc + b.byteLength, 0);
  const tar = new Uint8Array(totalLen);
  let pos = 0;
  for (const b of blocks) {
    tar.set(b, pos);
    pos += b.byteLength;
  }
  return gzipSync(tar);
}

describe("OpenCommentary tar & sync", () => {
  test("rozbalí tar.gz cez fflate a zahodí path traversal a binárky", () => {
    const archive = buildSyntheticTarGz([
      { name: "Komentar-OSR-99-1963-main/INDEX.md", content: "# Index\nAktuální znění k 1. 1. 2026" },
      { name: "Komentar-OSR-99-1963-main/../etc/passwd.md", content: "evil" },
      { name: "Komentar-OSR-99-1963-main/.github/workflows/ci.md", content: "hidden" },
      { name: "Komentar-OSR-99-1963-main/image.png", content: "png" },
      { name: "Komentar-OSR-99-1963-main/08-dokazovani.md", content: "## § 120 — Test\nVýklad." },
    ]);
    const files = extractMarkdownFromTarGz(archive);
    expect(files.map((f) => f.path)).toEqual(["INDEX.md", "08-dokazovani.md"]);
  });

  test("ETag 304 pre katalóg a deduplikácia súbežných syncov tarballu", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lawoss-oc-sync-"));
    const db = new OpenCommentaryDb(dir);
    cleanups.push(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const archive = buildSyntheticTarGz([
      { name: "Komentar-OSR-99-1963-main/INDEX.md", content: "# Index\nAktuální znění k 1. 1. 2026" },
      { name: "Komentar-OSR-99-1963-main/08-dokazovani.md", content: "## § 120 — Projednací zásada\nText výkladu." },
    ]);

    let catalogCalls = 0;
    let tarballCalls = 0;
    const sync = new OpenCommentarySync(db, async (input, init) => {
      const url = String(input);
      if (url.includes("repos-index.json")) {
        catalogCalls++;
        const ifNoneMatch = new Headers(init?.headers).get("if-none-match");
        if (ifNoneMatch === '"etag-1"') return new Response(null, { status: 304 });
        return new Response(
          JSON.stringify({
            repos: [
              {
                name: "Komentar-OSR-99-1963",
                jurisdiction: "cz",
                lawNumber: "99/1963 Sb.",
                title: "Občanský soudní řád",
                shortCode: "OSŘ",
                default_branch: "main",
                updated_at: "2026-12-14T10:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { ETag: '"etag-1"' } },
        );
      }
      if (url.includes("codeload.github.com")) {
        tarballCalls++;
        return new Response(Buffer.from(archive), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    await sync.refreshCatalogIfStale(true);
    await sync.refreshCatalogIfStale(true);
    expect(catalogCalls).toBe(2);
    expect(await db.getMeta("catalog_etag")).toBe('"etag-1"');

    // Dva paralelné synce rovnakého zákona stiahnu tarball iba 1×
    const [first, second] = await Promise.all([
      sync.syncLaw("Komentar-OSR-99-1963", true),
      sync.syncLaw("Komentar-OSR-99-1963", true),
    ]);
    expect(tarballCalls).toBe(1);
    expect(first?.provisions).toHaveLength(1);
    expect(second?.provisions).toHaveLength(1);
  });
});

test("tarball s 2006 súbormi ako komentár OZ 89/2012 sa rozbalí (MČ 16. 12. 2026)", () => {
  const entries = Array.from({ length: 2006 }, (_, i) => ({ name: `Komentar-OZ-89-2012-main/judikatura/NS-${i}.md`, content: `# Karta ${i}\n` }));
  expect(extractMarkdownFromTarGz(buildSyntheticTarGz(entries)).length).toBe(2006);
});
