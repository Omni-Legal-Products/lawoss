import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { DocxReviewer } from "@eigenpal/docx-editor-agents";
import { toProseDoc, fromProseDoc } from "@eigenpal/docx-editor-core/prosemirror/conversion";
import { buildDocx } from "../../server/src/lawoss/docx-writer.ts";
import { DOCX_AI_PROPERTIES } from "../../server/src/lawoss/ai-content-marking.ts";
import { preserveWordFormatting } from "../src/react-app/domains/session/artifacts/docx-agent-formatting.ts";
import { finalizeWordPackage, readWordMetadata } from "../src/react-app/domains/session/artifacts/docx-word-package.ts";

// LAWOSS (PR #672): the AI Act art. 50(2) marking lives only in docProps/custom.xml, so it must survive
// every save from the Word editor. This guards the current editor and any future editor upgrade.

const generated = () =>
  new Uint8Array(buildDocx({ title: "Výzva", blocks: [{ type: "paragraph", text: "Vyzývame Vás na zaplatenie dlžnej sumy." }] })).buffer;

async function aiProperties(buffer: ArrayBuffer) {
  const zip = await JSZip.loadAsync(buffer);
  const custom = await zip.file("docProps/custom.xml")?.async("string");
  const types = await zip.file("[Content_Types].xml")?.async("string");
  const rels = await zip.file("_rels/.rels")?.async("string");
  return { custom: custom ?? "", types: types ?? "", rels: rels ?? "" };
}

function assertMarked({ custom, types, rels }: Awaited<ReturnType<typeof aiProperties>>) {
  for (const [name, value] of DOCX_AI_PROPERTIES) {
    assert.match(custom, new RegExp(`name="${name}"[^>]*>\\s*<vt:\\w+>${String(value).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}</vt:\\w+>`));
  }
  assert.match(types, /PartName="\/docProps\/custom\.xml"/);
  assert.match(rels, /custom-properties" Target="docProps\/custom\.xml"/);
}

test("AI marking of a generated document survives an editor save, a revision and a second save", async () => {
  const original = generated();
  assertMarked(await aiProperties(original));

  const reviewer = await DocxReviewer.fromBuffer(original, "Test Counsel");
  reviewer.addComment(0, "Skontrolovať výšku sumy.");
  const document = reviewer.toDocument();
  const pm = toProseDoc(document);
  const converted = fromProseDoc(pm, document);
  const saved = await new DocxReviewer(converted, "Test Counsel", original).toBuffer();
  const once = await finalizeWordPackage(await preserveWordFormatting(saved, pm, converted), await readWordMetadata(original));
  assertMarked(await aiProperties(once));

  const again = await DocxReviewer.fromBuffer(once, "Test Counsel");
  again.rejectAll();
  const twice = await finalizeWordPackage(await again.toBuffer(), await readWordMetadata(once));
  assertMarked(await aiProperties(twice));
});
