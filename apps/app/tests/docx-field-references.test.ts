import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseDocx } from "@eigenpal/docx-editor-core/docx";
import type { Layout } from "@eigenpal/docx-editor-core/layout-engine";
import { schema } from "@eigenpal/docx-editor-core/prosemirror";
import { toProseDoc } from "@eigenpal/docx-editor-core/prosemirror/conversion";
import { EditorState } from "prosemirror-state";
import { resolveWordFields, wordParagraphs } from "../src/react-app/domains/session/artifacts/docx-fields";
import { emptyWordMetadata } from "../src/react-app/domains/session/artifacts/docx-word-package";

const metadata = emptyWordMetadata();
const { doc, paragraph, field } = schema.nodes;
const reference = (instruction: string, fldLock = false) =>
  field.create({ fieldType: instruction.split(" ")[0], instruction, fldLock, displayText: "cached" });

test("only numbered references search body paragraphs, once per target in a story", () => {
  const body = doc.create(null, Array.from({ length: 40 }, (_, id) =>
    paragraph.create({ bookmarks: [{ id, name: "B" + id }] }, schema.text("Clause " + id))));
  const plain = doc.create(null, paragraph.create(null, [
    reference("REF B39"), reference("PAGEREF B39"), reference("NOTEREF B39"),
    reference("REF B39 \\w", true), reference("REF Missing \\w"),
  ]));
  const numbered = doc.create(null, paragraph.create(null, [
    reference("REF B39 \\n"), reference("REF B39 \\r"), reference("REF B39 \\w"), reference("REF B20 \\w"),
  ]));

  // Count visits to the first paragraph without patching shared prototypes.
  const paragraphs = wordParagraphs(body);
  const first = paragraphs[0];
  let visits = 0;
  paragraphs[0] = { ...first, get node() { visits++; return first.node; } };
  try {
    assert.deepEqual([...resolveWordFields(plain, null, metadata, undefined, body)], [
      [1, "Clause 39"], [5, "Error! Reference source not found."],
    ]);
    assert.equal(visits, 0);
    assert.deepEqual([...resolveWordFields(numbered, null, metadata, undefined, body).values()],
      ["Clause 39", "Clause 39", "Clause 39", "Clause 20"]);
    assert.equal(visits, 2);
  } finally {
    paragraphs[0] = first;
  }
});

test("REF and PAGEREF use the last duplicate, even for an empty range in a table", () => {
  const cell = schema.node("tableCell", null, paragraph.create(null, [
    schema.nodes.bookmarkStart.create({ id: 2, name: "A B" }),
    schema.nodes.bookmarkEnd.create({ id: 2 }),
  ]));
  const body = doc.create(null, [
    paragraph.create({ bookmarks: [{ id: 1, name: "A B" }] }, schema.text("First")),
    schema.node("table", null, schema.node("tableRow", null, cell)),
  ]);
  const story = doc.create(null, paragraph.create(null, [
    reference('ref "A B" \\h'), reference('REF "A B" \\n'), reference('PAGEREF "A B"'),
    reference("REF"), reference("PAGEREF Missing"), reference("REF Missing", true),
  ]));
  const missing = "Error! Reference source not found.";
  assert.deepEqual([...resolveWordFields(story, null, metadata, undefined, body)],
    [[1, ""], [2, ""], [4, missing], [5, missing]]);
  const pageSize = { w: 800, h: 1000 };
  const layout: Layout = {
    pageSize,
    pages: [0, body.child(0).nodeSize].map((pmStart, i) => ({
      number: i + 1, size: pageSize, margins: { top: 40, bottom: 40, left: 40, right: 40 },
      fragments: [{ kind: "paragraph", blockId: String(i), pmStart, pmEnd: pmStart + body.child(i).nodeSize,
        x: 40, y: 40, width: 720, height: 20, fromLine: 0, toLine: 1 }],
    })),
  };
  assert.equal(resolveWordFields(story, layout, metadata, layout.pages[0], body).get(3), "2");
});

test("a reused story follows body renumbering and undo without changing switch spelling", async () => {
  const bytes = await readFile(new URL("../scripts/fixtures/legal-word-workflows.docx", import.meta.url));
  const body = toProseDoc(await parseDocx(new Uint8Array(bytes).buffer));
  const target = wordParagraphs(body).find(item => item.bookmark === "Rueckbau");
  assert.ok(target);
  const story = doc.create(null, paragraph.create(null, [
    reference("REF Rueckbau \\w"), reference("REF Rueckbau \\r"), reference("REF Rueckbau \\n"),
    reference("REF Rueckbau"), reference("REF Rueckbau \\N"), reference("REF Rueckbau \\word"),
  ]));
  const clause = paragraph.create({ ...target.node.attrs, bookmarks: null, _originalRunBoundaries: null }, schema.text("New"));
  const state = EditorState.create({ doc: body });
  const changed = state.apply(state.tr.insert(target.pos, clause)).doc;
  const resolve = (current: typeof body) => [...resolveWordFields(story, null, metadata, undefined, current).values()];
  const original = resolve(body);
  assert.deepEqual(original.slice(0, 3), ["8", "8", "8"]);
  assert.ok(original[3] && original[3] !== "8");
  assert.deepEqual(original.slice(4), [original[3], original[3]]);
  assert.deepEqual(resolve(changed), ["9", "9", "9", ...original.slice(3)]);
  assert.deepEqual(resolve(body), original);
});
