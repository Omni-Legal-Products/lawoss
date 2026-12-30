import { expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { zipSync, strToU8 } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { extractCorpusText, officeText } from "./extract.js";
import { docxEvidence } from "../reviews/evidence.js";
import { DocumentPreparation } from "../document-preparation/service.js";
import { OcrManager } from "../ocr/manager.js";
import { OcrService } from "../ocr/service.js";

test("extracts XLSX shared strings/values, slide text and OpenDocument content", () => {
  const xlsx = zipSync({ "xl/sharedStrings.xml": strToU8('<sst><si><t>Germany</t></si></sst>'), "xl/worksheets/sheet1.xml": strToU8('<worksheet><row><c t="s"><v>0</v></c><c><v>42</v></c></row></worksheet>') });
  expect(officeText(xlsx, ".xlsx")).toContain("Germany\t42");
  // openpyxl/lxml zapisujú SpreadsheetML s prefixom menného priestoru; bunky, vložené reťazce aj vypočítané hodnoty ostávajú.
  const ns = 'xmlns:ns0="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const prefixed = zipSync({
    "xl/sharedStrings.xml": strToU8(`<ns0:sst ${ns}><ns0:si><ns0:t>Spoločný reťazec</ns0:t></ns0:si></ns0:sst>`),
    "xl/worksheets/sheet1.xml": strToU8(`<ns0:worksheet ${ns}><ns0:cols><ns0:col min="1" max="1"/></ns0:cols><ns0:sheetData>`
      + '<ns0:row r="1"><ns0:c r="A1" t="inlineStr"><ns0:is><ns0:t>Položka</ns0:t></ns0:is></ns0:c><ns0:c r="B1" s="1"/><ns0:c r="C1" t="s"><ns0:v>0</ns0:v></ns0:c></ns0:row>'
      + '<ns0:row r="2"><ns0:c r="A2" t="n"><ns0:v>19.25</ns0:v></ns0:c><ns0:c r="B2"><ns0:f>ROUND(A2*6,2)</ns0:f><ns0:v>115.50</ns0:v></ns0:c></ns0:row>'
      + "</ns0:sheetData></ns0:worksheet>"),
  });
  const sheet = officeText(prefixed, ".xlsx");
  expect(sheet).toContain("Položka\t\tSpoločný reťazec");
  expect(sheet).toContain("19.25\t115.50");
  expect(officeText(zipSync({ "ppt/slides/slide1.xml": strToU8('<p:sld><a:p><a:t>Assignment &amp; consent</a:t></a:p></p:sld>') }), ".pptx")).toContain("Assignment & consent");
  expect(officeText(zipSync({ "content.xml": strToU8('<text:p>Contract term</text:p>') }), ".odt")).toContain("Contract term");
});

test("corpus-only EML reads flag unprepared attachments without retaining their binary buffers", async () => {
  const root = await mkdtemp(join(tmpdir(), "corpus-email-"));
  const manager = new OcrManager(join(root, "ocr")), prep = new DocumentPreparation(manager);
  try {
    await writeFile(join(root, "email.eml"), ['MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="mail"', '', '--mail', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', 'U3ludGhldGljIGVtYWlsIGJvZHku', '--mail', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="evidence.txt"', '', 'Unread attachment evidence', '--mail--'].join('\r\n'));
    const result = await extractCorpusText(root, "email.eml", prep, new AbortController().signal);
    expect(result.text).toBe("Synthetic email body."); expect(result.complete).toBe(false);
    expect(result.issue).toContain("attachments"); expect(result).not.toHaveProperty("attachments");
  } finally { prep.stop(); manager.stop(); await rm(root, { recursive: true, force: true }); }
});

test("large DOCX yields to cancellation and preserves text across XML boundaries", async () => {
  const run = "<w:p><w:r><w:t>Zmluva &amp; &#x10D;l. 4</w:t><w:tab/><w:t>cena</w:t><w:br/></w:r></w:p>";
  const bytes = zipSync({
    "word/header1.xml": strToU8("<w:p><w:t>Hlavička</w:t></w:p>"),
    "word/document.xml": strToU8(`<w:document>${run.repeat(2600)}<w:ins><w:t>koniec</w:t></w:ins></w:document>`),
  });
  const controller = new AbortController();
  setImmediate(() => controller.abort(new Error("stop extraction")));
  await expect(docxEvidence(bytes, controller.signal)).rejects.toThrow("stop extraction");
  const pages = await docxEvidence(bytes);
  expect(pages).toHaveLength(2);
  expect(pages[0].status).toBe("needs-review");
  expect(pages[0].text).toBe("[word/document.xml]\n" + "Zmluva & čl. 4\tcena\n\n\n".repeat(2600) + "koniec");
  expect(pages[1].text).toBe("[word/header1.xml]\nHlavička\n\n");
});

test("native text, DOCX and searchable PDFs avoid OCR; images automatically use it", async () => {
  const root = await mkdtemp(join(tmpdir(), "corpus-extract-")); let ocrCalls = 0;
  const prep = new DocumentPreparation(new OcrManager(join(root, "ocr")), { snapshot: async () => ({ fingerprint: "test", service: new OcrService([{ info: { id: "fixture", label: "Fixture", execution: "local", model: "fixture", languages: null, regions: false, warnings: [] }, recognize: async () => { ocrCalls++; return { text: "The document contains an assignment clause.", regions: [], truncated: false }; } }], "fixture") }) });
  try {
    const signal = new AbortController().signal;
    await writeFile(join(root, "a.txt"), "Original text.");
    expect((await extractCorpusText(root, "a.txt", prep, signal)).text).toBe("Original text.");
    await writeFile(join(root, "a.docx"), zipSync({ "word/document.xml": strToU8('<w:document><w:p><w:t>Assignment needs consent.</w:t></w:p></w:document>') }));
    expect((await extractCorpusText(root, "a.docx", prep, signal)).text).toContain("Assignment needs consent.");
    const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage().drawText("This document permits assignment with the prior written consent of the counterparty.", { font, size: 12 });
    await writeFile(join(root, "a.pdf"), await pdf.save());
    const native = await extractCorpusText(root, "a.pdf", prep, signal);
    expect(native.extraction).toBe("native"); expect(native.text).toContain("prior written consent"); expect(ocrCalls).toBe(0);
    await writeFile(join(root, "scan.png"), await readFile(new URL("../ocr/fixtures/bilingual.png", import.meta.url)));
    const image = await extractCorpusText(root, "scan.png", prep, signal);
    expect(image.extraction).toBe("ocr"); expect(image.text).toContain("assignment clause"); expect(ocrCalls).toBe(1);
  } finally { prep.stop(); await rm(root, { recursive: true, force: true }); }
});
