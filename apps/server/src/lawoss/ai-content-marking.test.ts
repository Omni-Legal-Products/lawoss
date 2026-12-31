import { expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { AI_DIGITAL_SOURCE_TYPE, MARKDOWN_AI_MARKER, markMarkdown } from "./ai-content-marking.js";
import { buildDocx } from "./docx-writer.js";
import { prepareNewFile } from "./file-create.js";

const content = { title: "Predžalobná výzva SYN", blocks: [{ type: "paragraph" as const, text: "Vážený pán SYN, vyzývame Vás." }] };

test("a generated Word file carries the AI marking in custom properties only, deterministically", () => {
  const bytes = buildDocx(content);
  const files = unzipSync(bytes);
  const custom = strFromU8(files["docProps/custom.xml"]!);
  expect(custom).toContain('name="AIGenerated"><vt:bool>true</vt:bool>');
  expect(custom).toContain(`name="DigitalSourceType"><vt:lpwstr>${AI_DIGITAL_SOURCE_TYPE}</vt:lpwstr>`);
  expect(custom).toContain('name="AIGenerator"><vt:lpwstr>LAWOSS</vt:lpwstr>');
  expect(strFromU8(files["[Content_Types].xml"]!)).toContain('PartName="/docProps/custom.xml"');
  expect(strFromU8(files["_rels/.rels"]!)).toContain('relationships/custom-properties" Target="docProps/custom.xml"');
  // The visible document is unchanged: no notice in the body.
  expect(strFromU8(files["word/document.xml"]!)).not.toMatch(/AI|LAWOSS|2024\/1689/);
  expect(buildDocx(content)).toEqual(bytes);
});

test("Markdown gets one invisible marker at the end; text and the card preview stay as written", () => {
  expect(markMarkdown("# Poznámka")).toBe(`# Poznámka\n${MARKDOWN_AI_MARKER}\n`);
  expect(markMarkdown("# Poznámka\n")).toBe(`# Poznámka\n${MARKDOWN_AI_MARKER}\n`);
  expect(markMarkdown(markMarkdown("x"))).toBe(markMarkdown("x"));
  const file = prepareNewFile({ operation: "create_file", path: "poznamka.md", format: "md", content: "# Poznámka SYN" });
  expect(Buffer.from(file.bytes).toString("utf8")).toBe(`# Poznámka SYN\n${MARKDOWN_AI_MARKER}\n`);
  expect(file.preview).toBe("# Poznámka SYN");
  expect(file.size).toBe(file.bytes.byteLength);
});

test("plain text stays byte-for-byte as written", () => {
  const file = prepareNewFile({ operation: "create_file", path: "poznamka.txt", format: "txt", content: "SYN poznamky" });
  expect(Buffer.from(file.bytes).toString("utf8")).toBe("SYN poznamky");
});

test("odkazy na citované zdroje sa do súborov nedostanú, ostane názov citácie (návrh č. 97)", () => {
  const cited = 'Lehota plynie podľa [§ 77 Zákonníka práce](lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30 "v lehote dvoch mesiacov").';
  const plain = "Lehota plynie podľa § 77 Zákonníka práce.";
  expect(prepareNewFile({ operation: "create_file", path: "a.md", format: "md", content: cited }).preview).toBe(plain);
  const word = prepareNewFile({ operation: "create_file", path: "a.docx", format: "docx", content: { title: cited, blocks: [{ type: "paragraph", text: cited }, { type: "list", ordered: false, items: [cited] }] } });
  expect(word.title).toBe(plain);
  expect(word.preview).toBe(`${plain} ${plain}`);
  expect(strFromU8(unzipSync(word.bytes)["word/document.xml"]!)).not.toContain("lawoss-zdroj");
});
