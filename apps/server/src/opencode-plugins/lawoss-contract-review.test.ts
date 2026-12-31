// Návrh č. 100: zmluvu na overenie citátov číta appka, nie model. Nález s vymysleným citátom sa vráti na opravu.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { ContractReviewSchema, type ContractReviewInput, type ContractText } from "@legalwork/types/lawoss-contract-review";
import type { OfficialTextResult } from "@legalwork/types/lawoss-source-citation";
import type { ServerConfig } from "../types.js";
import { scopedWikiRuntime } from "../wiki/scoped-runtime.test-helper.js";
import { lawossNativePlugin } from "./lawoss-native-test-support.js";
import ViewTools, { contractReview, contractReviewOutput } from "./lawoss-view-tools.js";

const DUE = "Faktúra je splatná do 90 dní odo dňa jej doručenia objednávateľovi.";
const finding = { kind: "risk" as const, title: "Splatnosť 90 dní", quote: DUE, reason: "Dlhé čakanie na peniaze.", proposal: DUE.replace("90", "30") };
const input = (findings: ContractReviewInput["findings"], path = "Zmluva o dielo.docx"): ContractReviewInput => ({ path, client: "zhotoviteľ", law: "sk", findings });

const docx = (paragraphs: string[]) => zipSync({ "word/document.xml": strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`) });

async function office(run: (tool: (value: unknown) => Promise<string>, directory: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-contract-review-")));
  const directory = join(root, "SYN-client"); await mkdir(directory);
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: "synthetic-client", hostToken: "synthetic-host",
    configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [{ id: "syn", path: directory, name: "SYN Client", preset: "starter", workspaceType: "local" }],
    authorizedRoots: [directory], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false };
  const runtime = await scopedWikiRuntime(config, "syn-session", directory);
  try {
    await runtime.run(async () => {
      const plugin = await lawossNativePlugin(ViewTools, { sessionID: "syn-session", directory });
      await run(async (value) => String(await plugin.tool.lawoss_contract_review!.execute(value)), directory);
    });
  } finally { await runtime.close(); await rm(root, { recursive: true, force: true }); }
}

test("Word v priečinku klienta: citát sa overí v súbore, súbor ostane bez zmeny", () => office(async (tool, directory) => {
  const bytes = docx(["Zmluva o dielo", DUE, "Zmluva je účinná dňom podpisu."]);
  await writeFile(join(directory, "Zmluva o dielo.docx"), bytes);
  const review = ContractReviewSchema.parse(JSON.parse(await tool(input([finding]))));
  expect(review).toMatchObject({ path: "Zmluva o dielo.docx", format: "docx", hash: createHash("sha256").update(bytes).digest("hex"), read: { complete: true, paragraphs: 3 } });
  expect(review.findings[0]).toMatchObject({ n: 1, quote: DUE, proposal: DUE.replace("90", "30") });
  expect(Buffer.from(await readFile(join(directory, "Zmluva o dielo.docx"))).equals(Buffer.from(bytes))).toBe(true);
  const rejected = JSON.parse(await tool(input([finding, { ...finding, quote: "Zhotoviteľ ručí celým svojím majetkom bez obmedzenia." }])));
  expect(rejected).toMatchObject({ ok: false, shown: false, rejected: [{ index: 2, field: "quote" }] });
}));

test("PDF nesie stranu; prázdny sken sa nevydáva za prečítanú zmluvu", () => office(async (tool, directory) => {
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText("Strana jedna, uvodne ustanovenia zmluvy.", { x: 40, y: 700, size: 11, font });
  pdf.addPage().drawText("Zmluvna pokuta je 0,5 percenta denne bez hornej hranice.", { x: 40, y: 700, size: 11, font });
  await writeFile(join(directory, "zmluva.pdf"), await pdf.save());
  const review = ContractReviewSchema.parse(JSON.parse(await tool(input([{ ...finding, quote: "Zmluvna pokuta je 0,5 percenta denne bez hornej hranice.", proposal: undefined }], "zmluva.pdf"))));
  expect(review).toMatchObject({ format: "pdf", read: { pages: 2 }, findings: [{ page: 2 }] });
  const scan = await PDFDocument.create(); scan.addPage();
  await writeFile(join(directory, "sken.pdf"), await scan.save());
  expect(JSON.parse(await tool(input([], "sken.pdf")))).toMatchObject({ ok: false, shown: false });
}));

test("zákon sa číta raz na ustanovenie ku dňu posudzovania; výpadok zbierky sa prizná", async () => {
  const contract: ContractText = { path: "z.docx", hash: "h", format: "docx", complete: true, sections: [{ part: "body", page: null, text: DUE, complete: true }] };
  const asked: string[] = [];
  const law = { source: "lawoss-zdroj://sk/predpis/513/1991/340a", quote: "lehota najviac 60 dní" };
  const found: OfficialTextResult = { status: "found", source: "slovlex", lawTitle: "Obchodný zákonník", citation: "513/1991 Zb.", text: "Dohodnutá lehota najviac 60 dní.", date: "2026-06-01", effectiveFrom: null, effectiveTo: null, sourceUrl: null, checkedAt: "2026-12-31T00:00:00.000Z" };
  const conflict = { ...finding, kind: "conflict" as const, law: [law] };
  const ok = await contractReview({ ...input([conflict, { ...conflict, title: "Druhý" }]), date: "2026-06-01" }, contract, async (target) => { asked.push(`${target.provision}@${target.date}`); return found; }, "2026-12-31");
  expect(asked).toEqual(["340a@2026-06-01"]);
  expect(ContractReviewSchema.parse(JSON.parse(contractReviewOutput(ok))).findings.map((item) => item.kind)).toEqual(["conflict", "conflict"]);
  const down = JSON.parse(contractReviewOutput(await contractReview(input([conflict]), contract, async () => null, "2026-12-31")));
  expect(down).toMatchObject({ ok: true, counts: { conflict: 0, risk: 1 }, findings: [{ kind: "risk", lawUnverified: true }] });
  expect(down.unverifiedLaw).toContain("findings 1");
});
