import { expect, test } from "bun:test";
import * as XLSX from "xlsx";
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

test("a workbook the parser refuses reports its error", async () => {
  await expect(openWorkbookOffThread(new TextEncoder().encode("not a workbook").buffer, "broken.xlsx")).rejects.toThrow();
});

test("a sheet past 100,000 rows is refused before the full parse", async () => {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(await fixture());
  const path = Object.keys(zip.files).find((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))!;
  const xml = await zip.file(path)!.async("string");
  zip.file(path, xml.replace("</sheetData>", '<row r="100001"><c r="A100001"><v>1</v></c></row></sheetData>'));
  const big = await zip.generateAsync({ type: "arraybuffer" });
  await expect(openWorkbookOffThread(big, "big.xlsx")).rejects.toThrow();
});

test("LAWOSS: an error cell shows its error text, and saving keeps the sheet range", async () => {
  const rows = Array.from({ length: 3 }, (_, r) => Array.from({ length: 4 }, (_, c) => r + c));
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet.A1 = { t: "e", v: 7, w: "#DIV/0!", f: "1/0" };
  const file = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(file, sheet, "Data");
  const adapter = await openWorkbookOffThread(XLSX.write(file, { type: "array", bookType: "xlsx" }), "errors.xlsx");
  try {
    const book = structuredClone(adapter.book), cells = book.sheets["sheet-0"]!.cellData!;
    expect(cells[0]![0]).toMatchObject({ v: "#DIV/0!", f: "=1/0" });
    cells[1]![1]!.v = 42;
    const saved = XLSX.read(await adapter.save(book), { type: "array" }).Sheets.Data!;
    expect(saved.B2.v).toBe(42);
    expect(saved["!ref"]).toBe("A1:D3");
  } finally {
    adapter.dispose();
  }
});
