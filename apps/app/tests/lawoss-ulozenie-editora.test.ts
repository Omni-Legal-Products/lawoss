// Test alfy 50 (27. 12. 2026): po Uložiť sa Word aj tabuľka načítali znova, kurzor skočil na začiatok a Späť zmizlo.
import { expect, test } from "bun:test";
import { binaryPreviewLoading, savedDocxSnapshot, type DocxSnapshot } from "../src/react-app/domains/session/artifacts/docx-document-state";

const opened: DocxSnapshot = { kind: "binary", data: new ArrayBuffer(1), contentType: null, updatedAt: 1, revision: 1 };

test("uložený dokument ostane v tom istom editore, aj kým jeho nové bajty nemajú adresu na zobrazenie", () => {
  const saved = savedDocxSnapshot(opened, new ArrayBuffer(2), 2);
  expect(saved.revision).toBe(opened.revision);
  expect(binaryPreviewLoading(true, saved, null)).toBe(false);
});

test("prvé otvorenie editora čaká na dokument, PDF a obrázok na adresu", () => {
  expect(binaryPreviewLoading(true, null, "blob:x")).toBe(true);
  expect(binaryPreviewLoading(false, null, null)).toBe(true);
  expect(binaryPreviewLoading(false, null, "blob:x")).toBe(false);
});
