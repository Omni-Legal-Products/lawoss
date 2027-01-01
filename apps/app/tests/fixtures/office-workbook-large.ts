import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { openWorkbook } from "../../src/react-app/domains/session/artifacts/office-workbook";
import { largeWorkbook } from "./office-workbook-data";

const seed = await readFile("scripts/fixtures/office-review.xlsx");
const count = Number(process.argv[2]);
assert.ok(count === 1500 || count === 2000);
const adapter = await openWorkbook(await largeWorkbook(seed, count), "large.xlsx");
const data = adapter.book.sheets["sheet-1"]!.cellData!;
assert.equal(Object.keys(data[count]!).length, 100);
// The rightmost and bottommost cells are in different rows after the edit.
data[0]![100] = { v: 42, t: 2, s: { n: { pattern: "0.0000" } } };
const saved = await adapter.save(adapter.book);
const reopened = XLSX.read(saved, { type: "array", sheetStubs: true, cellFormula: true, cellNF: true });
assert.equal(reopened.Sheets.Rates!["!ref"], `A1:CW${count + 1}`);
assert.equal(reopened.Sheets.Rates!.CW1.v, 42);
assert.equal(reopened.Sheets.Rates!.CW1.z, "0.0000");
assert.ok(reopened.Sheets.Rates![`CV${count + 1}`]);
assert.equal(reopened.Sheets.Rates!.B1.v, "VAT");
assert.equal(reopened.Sheets["Matter budget"]!.D4.f, "B4*C4");
const zip = await JSZip.loadAsync(seed);
const output = await JSZip.loadAsync(saved);
assert.equal(await output.file("xl/charts/chart1.xml")!.async("string"), await zip.file("xl/charts/chart1.xml")!.async("string"));
console.log("Workbook round trip passed");
