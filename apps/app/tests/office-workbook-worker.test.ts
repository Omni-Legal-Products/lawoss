import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { t } from "../src/i18n";
import { openWorkbookOffThread } from "../src/react-app/domains/session/artifacts/office-workbook-client";

const fixture = () => Bun.file(new URL("../scripts/fixtures/office-review.xlsx", import.meta.url)).arrayBuffer();

test("a workbook opens and saves in its worker, leaving the caller's buffer intact", async () => {
  const buffer = await fixture();
  const adapter = await openWorkbookOffThread(buffer, "test.xlsx");
  try {
    expect(buffer.byteLength).toBeGreaterThan(0);
    expect(adapter.book.sheetOrder).toHaveLength(2);
    expect(new Uint8Array(await adapter.save(adapter.book))).toEqual(new Uint8Array(buffer));
    const book = structuredClone(adapter.book);
    book.sheets["sheet-1"]!.cellData![0]![0]!.v = 0.2;
    expect(XLSX.read(await adapter.save(book), { type: "array" }).Sheets.Rates?.A1.v).toBe(0.2);
  } finally {
    adapter.dispose();
  }
});

test("the worker snapshots in-place edits and retains its baseline after a failed save", async () => {
  const buffer = await fixture();
  const adapter = await openWorkbookOffThread(buffer, "test.xlsx");
  try {
    const { book } = adapter;
    const quantity = book.sheets["sheet-0"]!.cellData![3]![1]!;
    const rates = book.sheets["sheet-1"]!;
    const original = quantity.v;
    quantity.v = 12;
    const first = adapter.save(book);
    quantity.v = 21;
    expect(XLSX.read(await first, { type: "array" }).Sheets["Matter budget"]?.B4.v).toBe(12);

    // Reject the second sheet after the worker has patched the first.
    rates.name = "Renamed";
    await rejects(adapter.save(book), { message: t("workbook.structure_changes_unsupported") });
    rates.name = "Rates";
    const retry = await adapter.save(book);
    expect(XLSX.read(retry, { type: "array" }).Sheets["Matter budget"]?.B4.v).toBe(21);

    quantity.v = original;
    expect(new Uint8Array(await adapter.save(book))).toEqual(new Uint8Array(buffer));
  } finally {
    adapter.dispose();
  }
});

test("a workbook the parser refuses reports its error", async () => {
  await expect(openWorkbookOffThread(new TextEncoder().encode("not a workbook").buffer, "broken.xlsx")).rejects.toThrow();
});

for (const rows of [1500, 2000]) test(`editing a worksheet with ${rows * 100} cells preserves its full range in V8`, async () => {
  // Bun permits larger argument lists than V8, the engine used in the desktop worker.
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "fixtures/office-workbook-large.ts")],
    target: "node", format: "esm", external: ["@univerjs/core", "@xmldom/xmldom", "jszip", "xlsx"],
  });
  expect(build.success).toBe(true);
  expect(build.outputs).toHaveLength(1);
  const result = spawnSync("node", ["--input-type=module", "-", String(rows)], {
    cwd: join(import.meta.dir, ".."), input: await build.outputs[0]!.text(), encoding: "utf8", timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("Workbook round trip passed");
}, 35_000);

test("a sheet past 100,000 rows is refused before the full parse", async () => {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(await fixture());
  const path = Object.keys(zip.files).find((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))!;
  const xml = await zip.file(path)!.async("string");
  zip.file(path, xml.replace("</sheetData>", '<row r="100001"><c r="A100001"><v>1</v></c></row></sheetData>'));
  const big = await zip.generateAsync({ type: "arraybuffer" });
  await expect(openWorkbookOffThread(big, "big.xlsx")).rejects.toThrow();
});
