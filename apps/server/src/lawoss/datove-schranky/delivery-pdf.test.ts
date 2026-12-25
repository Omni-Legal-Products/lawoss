import { expect, test } from "bun:test";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { nativeCanvas } from "../../document-preparation/lazy-assets.js";
import { renderDeliveryReceiptPdf } from "./delivery-pdf.js";
import { parseDataBoxId, parseMessageId, type MessageEnvelope, type ParsedZfo } from "./isds-runtime.js";

Reflect.set(globalThis, "pdfjsWorker", await import("pdfjs-dist/legacy/build/pdf.worker.mjs"));

function makeEnvelope(overrides: Partial<MessageEnvelope> = {}): MessageEnvelope {
  return {
    id: parseMessageId("90012345"),
    senderName: "Městský soud v Praze",
    senderBoxId: parseDataBoxId("snkabbm"),
    senderAddress: "Spálená 6/2, 120 00 Praha 2",
    recipientName: "JUDr. Vojtěch Říha, Ph.D., advokát",
    recipientBoxId: parseDataBoxId("y2btkj3"),
    recipientAddress: "Moulíkova 2239/3, 150 00 Praha 5",
    annotation: "Výzva k vyjádření – Příliš žluťoučký kůň úpěl ďábelské ódy",
    senderRefNumber: "10 C 42/2026-18",
    recipientRefNumber: "RIHA-2026-08",
    senderIdent: "10 C 42/2026",
    recipientIdent: "SP-08/2026",
    deliveryTime: "2026-12-17T08:15:30.000+01:00",
    acceptanceTime: "2026-12-17T09:05:12.000+01:00",
    status: 6,
    statusText: "Doručena přihlášením",
    largeVolume: false,
    messageType: "V",
    senderType: 10,
    ambiguousRecipient: false,
    senderOrgUnit: "Občanskoprávní úsek",
    recipientOrgUnit: null,
    toHands: "JUDr. Vojtěch Říha, Ph.D.",
    personalDelivery: false,
    allowSubstDelivery: true,
    legalTitle: { law: "99", year: "1963", sect: "114b", par: "1", point: null },
    attachmentSizeKb: 420,
    ...overrides,
  };
}

async function extractPdfText(bytes: Uint8Array): Promise<{ numPages: number; pages: string[] }> {
  // Ensures @napi-rs/canvas globals aren't required only for text extraction, while reusing Bun-safe worker.
  await nativeCanvas();
  const loading = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const doc = await loading.promise;
  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
    }
    return { numPages: doc.numPages, pages };
  } finally {
    await loading.destroy();
  }
}

test("renders received message delivery receipt PDF with intact Czech diacritics, attachments, and dmHash", async () => {
  const receipt: ParsedZfo = {
    kind: "delivery_info",
    signatureVerified: false,
    envelope: makeEnvelope(),
    events: [
      { time: "2026-12-17T08:15:30.000+01:00", description: "EV5: Datová zpráva byla dodána do schránky adresáta." },
      { time: "2026-12-17T09:05:12.000+01:00", description: "EV11: Datová zpráva byla doručena přihlášením oprávněné osoby." },
    ],
    hash: { algorithm: "SHA-256", value: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=" },
    hasTimestamp: true,
    files: [],
    unreadableFiles: [],
  };
  const message: ParsedZfo = {
    kind: "message",
    signatureVerified: false,
    envelope: makeEnvelope(),
    events: [],
    hash: receipt.hash,
    hasTimestamp: false,
    files: [
      { name: "vyzva_soudu.pdf", originalName: "Výzva k vyjádření.pdf", mimeType: "application/pdf", metaType: "main", bytes: new Uint8Array(12_345) },
      { name: "priloha.pdf", originalName: "Příloha č. 1.pdf", mimeType: "application/pdf", metaType: "enclosure", bytes: new Uint8Array(4_321) },
    ],
    unreadableFiles: [],
  };

  const pdfBytes = await renderDeliveryReceiptPdf({
    direction: "received",
    receipt,
    message,
    generatedAt: new Date("2026-12-17T10:00:00.000+01:00"),
  });

  expect(Buffer.from(pdfBytes).subarray(0, 5).toString("ascii")).toBe("%PDF-");
  const { numPages, pages } = await extractPdfText(pdfBytes);
  expect(numPages).toBe(1);
  const fullText = pages.join("\n");
  for (const snippet of [
    "DATOVÉ SCHRÁNKY",
    "DORUČENKA DATOVÉ ZPRÁVY",
    "PŘIJATÉ ZPRÁVY",
    "DETAIL ZPRÁVY 90012345",
    "ODESÍLATEL",
    "ADRESÁT",
    "PŘEDMĚT",
    "DORUČENKA",
    "UDÁLOSTI ZPRÁVY",
    "PŘÍLOHY (2)",
    "ČÍSLA JEDNACÍ A SPISOVÉ ZNAČKY",
    "Přijatá datová zpráva",
    "90012345",
    "Městský soud v Praze",
    "snkabbm",
    "JUDr. Vojtěch Říha, Ph.D., advokát",
    "y2btkj3",
    "Příliš žluťoučký kůň úpěl ďábelské ódy",
    "EV5: Datová zpráva byla dodána do schránky adresáta.",
    "Výzva k vyjádření.pdf",
    "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    "DOD_90012345.zfo",
    "Strana 1 / 1",
  ]) {
    expect(fullText).toContain(snippet);
  }
});

test("renders sent message delivery receipt PDF even when not yet accepted", async () => {
  const receipt: ParsedZfo = {
    kind: "delivery_info",
    signatureVerified: false,
    envelope: makeEnvelope({
      id: parseMessageId("99001122"),
      senderName: "JUDr. Vojtěch Říha, Ph.D.",
      senderBoxId: parseDataBoxId("y2btkj3"),
      recipientName: "Obvodní soud pro Prahu 5",
      recipientBoxId: parseDataBoxId("x4iaer6"),
      acceptanceTime: null,
      status: 4,
      statusText: "Dodána do schránky adresáta",
      annotation: "Žaloba na zaplacení 250 000 Kč s příslušenstvím",
    }),
    events: [{ time: "2026-12-17T11:20:00.000+01:00", description: "EV5: Dodána do schránky adresáta." }],
    hash: null,
    hasTimestamp: false,
    files: [],
    unreadableFiles: [],
  };

  const pdfBytes = await renderDeliveryReceiptPdf({ direction: "sent", receipt });
  expect(Buffer.from(pdfBytes).subarray(0, 5).toString("ascii")).toBe("%PDF-");
  const { pages } = await extractPdfText(pdfBytes);
  expect(pages[0]).toContain("Odeslaná datová zpráva");
  expect(pages[0]).toContain("Zatím nedoručeno");
  expect(pages[0]).toContain("Obvodní soud pro Prahu 5");
});

test("paginates long delivery timelines cleanly across multiple A4 pages", async () => {
  const events = Array.from({ length: 42 }, (_, index) => ({
    time: `2026-12-17T${String(8 + (index % 10)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00.000+01:00`,
    description: `Událost č. ${index + 1}: Technický záznam ISDS s podrobným popisem doručování datové zprávy číslo ${index + 1}.`,
  }));
  const receipt: ParsedZfo = {
    kind: "delivery_info",
    signatureVerified: false,
    envelope: makeEnvelope(),
    events,
    hash: { algorithm: "SHA-256", value: "abc123def456==" },
    hasTimestamp: true,
    files: [],
    unreadableFiles: [],
  };

  const pdfBytes = await renderDeliveryReceiptPdf({ direction: "received", receipt });
  const { numPages, pages } = await extractPdfText(pdfBytes);
  expect(numPages).toBeGreaterThan(1);
  expect(pages[0]).toContain(`Strana 1 / ${numPages}`);
  expect(pages[numPages - 1]).toContain(`Strana ${numPages} / ${numPages}`);
  expect(pages[numPages - 1]).toContain("Událost č. 42");
});
