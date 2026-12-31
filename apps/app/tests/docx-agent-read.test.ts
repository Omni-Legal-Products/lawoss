import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDocx } from "@eigenpal/docx-editor-core/docx";
import { schema } from "@eigenpal/docx-editor-core/prosemirror";
import { toProseDoc } from "@eigenpal/docx-editor-core/prosemirror/conversion";
import { writingTemplate } from "../scripts/fixtures/writing-template";
import { readWordDocument } from "../src/react-app/domains/session/artifacts/docx-agent-read";
import { readWordMetadata } from "../src/react-app/domains/session/artifacts/docx-word-package";

test("text and formatting windows retain the full read's coverage without visiting note stories", async () => {
  const bytes = await writingTemplate();
  const document = await parseDocx(bytes);
  const metadata = await readWordMetadata(bytes);
  const doc = toProseDoc(document, { styles: document.package.styles });
  let visits = 0;
  const observed = { ...document, package: {
    ...document.package,
    get footnotes() { visits++; return document.package.footnotes; },
    get endnotes() { visits++; return document.package.endnotes; },
  } };
  const full = readWordDocument(doc, observed, null, metadata, {});
  assert.ok(full.structure?.notes.length);
  assert.ok(visits > 0);
  const cell = full.structure.paragraphs.find(item => item.location.area === "table");
  assert.ok(cell);
  visits = 0;
  for (const range of [{ fromIndex: 1, limit: 2 }, { paraId: cell.paraId }, { fromIndex: 2, toIndex: 99 }, { fromIndex: 99 }]) {
    const args = { ...range, includeStyles: true };
    const all = readWordDocument(doc, document, null, metadata, args);
    const text = readWordDocument(doc, observed, null, metadata, { ...args, view: "text" });
    const formatting = readWordDocument(doc, observed, null, metadata, { ...args, view: "formatting" });
    assert.deepStrictEqual(text, { ...all, view: "text", structure: undefined, formatting: undefined });
    assert.deepStrictEqual(formatting, { ...all, view: "formatting", structure: undefined, text: undefined });
  }
  assert.equal(visits, 0);
});

test("narrow reads keep formatting warnings, fallback handles and ambiguous paragraph errors", async () => {
  const bytes = await writingTemplate();
  const document = await parseDocx(bytes);
  const metadata = await readWordMetadata(bytes);
  const doc = schema.node("doc", null, [
    schema.node("paragraph", { paraId: "duplicate" }, schema.text("First")),
    schema.node("paragraph", { alignment: "both" }, [schema.text("Line"), schema.node("hardBreak"), schema.text("Two")]),
    schema.node("paragraph", { paraId: "duplicate" }, schema.text("Last")),
  ]);
  for (const view of ["text", "formatting"]) {
    const read = (paraId: string) => readWordDocument(doc, document, null, metadata, { view, paraId });
    const focused = read("@paragraph:1");
    assert.deepStrictEqual(focused.coverage, { fromIndex: 1, toIndex: 1, totalParagraphs: 3, nextIndex: null });
    assert.equal(focused.formattingWarnings.length, 1);
    assert.equal(focused.formattingWarnings[0].paraId, "@paragraph:1");
    assert.match(focused.formattingWarnings[0].message, /manual line breaks/);
    for (const id of ["duplicate", "absent"]) assert.throws(() => read(id), /Paragraph is missing or ambiguous/);
  }
  assert.throws(() => readWordDocument(doc, document, null, metadata, { view: "fields" }));
});
