import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { extensionToolDefinitions } from "../opencode-plugins/legalwork-extensions-preview.js";
import { buildDocx } from "./docx-writer.js";

const agent = fileURLToPath(new URL("../../resources/core-opencode/skills/docx-edit/assets/docx-agent.mjs", import.meta.url));

// Test alfy 48 (25. 12. 2026): model raz zo štyroch úprav autora vynechal a zmena niesla meno upstreamu.
test("sledovaná zmena bez zadaného autora nesie LAWOSS", async () => {
  const root = await mkdtemp(join(tmpdir(), "lawoss-docx-author-"));
  try {
    const source = join(root, "zmluva.docx");
    await writeFile(source, buildDocx({ blocks: [{ type: "paragraph", text: "Lehota je 30 dní." }] }));
    const run = (args: string[], input?: string) => {
      const child = spawnSync(process.execPath, [agent, ...args], { cwd: root, encoding: "utf8", input });
      expect(child.stderr).toBe("");
      return JSON.parse(child.stdout);
    };
    const paragraph = run(["inspect", source]).paragraphs.find((entry: { text: string }) => entry.text.includes("30 dní"));
    const result = run(["apply", source, "--plan", "-"], JSON.stringify({
      proposals: [{ paragraphIndex: paragraph.index, search: "30 dní", replaceWith: "15 dní" }],
    }));
    expect(result).toMatchObject({ ok: true, name: "zmluva.redlined.docx", proposalsAdded: 1 });
    const xml = strFromU8(unzipSync(await readFile(result.out))["word/document.xml"]!);
    expect(new Set([...xml.matchAll(/w:author="([^"]*)"/g)].map((match) => match[1]))).toEqual(new Set(["LAWOSS"]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Test alfy 50 (27. 12. 2026): asistent otvoril zmluvu v editore appky a zmenu uložil rovno do originálu.
test("dokument, ktorý advokát nemá otvorený, sa podľa skillu upravuje v kópii", async () => {
  const skill = await readFile(new URL("../../resources/core-opencode/skills/docx-edit/SKILL.md", import.meta.url), "utf8");
  const target = skill.slice(skill.indexOf("## Step 0"), skill.indexOf("## IN-APP LIVE mode"));
  expect(target).toContain("leave the original untouched");
  expect(target).toContain('`copy_to: "<same folder>/<name>.redlined.docx"`');
  // Model skill načítal a copy_to aj tak poslal prázdne, preto to hovorí aj sám argument.
  expect(extensionToolDefinitions().inapp_documents_open.args.copy_to.description).toContain('"<same folder>/<name>.redlined.docx"');
});
