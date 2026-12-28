import JSZip from "jszip";
import * as XLSX from "xlsx";

// Build a very wide sheet using blank cells to exercise the save walk without
// creating 200,000 individual strings. Preserve the seed workbook and ZIP dates.
export async function largeWorkbook(seed: Uint8Array, count: 1500 | 2000) {
  const zip = await JSZip.loadAsync(seed);
  const path = "xl/worksheets/sheet2.xml";
  const sheet = zip.file(path)!;
  const xml = await sheet.async("string");
  const columns = Array.from({ length: 100 }, (_, index) => XLSX.utils.encode_col(index));
  const rows = Array.from({ length: count }, (_, index) => {
    const row = index + 2;
    const cells = columns.map(column => `<c r="${column}${row}"/>`).join("");
    return `<row r="${row}">${cells}</row>`;
  });
  const updated = xml.replace('ref="A1:B1"', `ref="A1:CV${count + 1}"`).replace("</sheetData>", rows.join("") + "</sheetData>");
  zip.file(path, updated, { date: sheet.date, createFolders: false });
  return zip.generateAsync({ type: "arraybuffer" });
}
