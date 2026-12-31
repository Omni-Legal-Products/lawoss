import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { OfficialTextResultSchema } from "@legalwork/types/lawoss-source-citation";
import { decisionPluginLaunch, decisionText, lookUpDecision, startDecisionTools, type DecisionTools } from "./decision-source.js";

const ECLI = "ECLI:SK:NSSR:2026:9900000001.1";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const folder = async () => { const root = await mkdtemp(join(tmpdir(), "syn-rozhodnutie-")); roots.push(root); return root; };

async function pdf(pages: string[][]): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = document.addPage([595, 842]);
    lines.forEach((line, index) => page.drawText(line, { x: 50, y: 780 - index * 18, size: 11, font }));
  }
  return document.save();
}
const found = { matched: true, resolved: { provider: "nsud", providerId: "7", ecli: ECLI, spisovaZnacka: "99CdoPr/3/2026", sourceUrl: "https://www.nsud.sk/rozhodnutia/x/", notes: [] },
  decision: { court: { name: "Najvyšší súd SR" }, dateIssued: "2026-05-20T00:00:00" } };
const tools = (lookup: unknown, document: () => Promise<unknown> = async () => ({ savedPath: null })): DecisionTools => ({
  call: async (tool) => tool === "get_decision_by_reference" ? lookup : document(), close: async () => {},
});
const look = async (value: DecisionTools, reference = ECLI, root = "/nonexistent") =>
  OfficialTextResultSchema.parse(await lookUpDecision(value, reference, root, AbortSignal.timeout(20_000)));
const missed = (...notes: string[]) => tools({ matched: false, notes });

test("nenájdené je len vtedy, keď odpovedali všetky databázy", async () => {
  expect((await look(missed("No matching justice decision was found.", "No matching nsud decision was found."))).status).toBe("decision_not_found");
  expect((await look(missed("No matching nsud decision was found.", "Provider justice did not answer this lookup: fetch failed. A miss…"))).status).toBe("unavailable");
  expect((await look(missed())).status).toBe("unavailable");
  expect((await look(tools("nečakaná odpoveď"))).status).toBe("unavailable");
});

test("viac rozhodnutí pod značkou ani iné ECLI sa s citátom neporovnáva", async () => {
  expect((await look(missed('Ambiguous reference: justice has decisions under spisová značka "5C/1/2020" at 2 different courts, so none was picked.'), "5C/1/2020")).status).toBe("ambiguous");
  const several = { ...found, resolved: { ...found.resolved, notes: ["The same court file has 2 decisions; the first was returned. Others: …"] } };
  expect((await look(tools(several), "99CdoPr/3/2026")).status).toBe("ambiguous");
  const misplaced = { ...found, resolved: { ...found.resolved, spisovaZnacka: "99 CdoPr 3/2026" } };
  expect((await look(tools(misplaced), "199CdoPr/3/2026")).citation).toBe("199CdoPr/3/2026");
  expect((await look(tools(misplaced), "99CdoPr/3/2026")).lawTitle).toBe("Najvyšší súd SR");
  const prefixed = { ...found, resolved: { ...found.resolved, spisovaZnacka: "K2-99Cpr/1/2023" } };
  for (const [reference, court] of [["K2-99Cpr/1/2023", "Najvyšší súd SR"], ["99Cpr/1/2023", "Najvyšší súd SR"], ["K1-99Cpr/1/2023", null]] as const) expect((await look(tools(prefixed), reference)).lawTitle).toBe(court);
  const other = await look(tools({ ...found, resolved: { ...found.resolved, ecli: "ECLI:SK:NSSR:2026:9999999999.1" } }));
  expect(other).toMatchObject({ status: "unavailable", sourceUrl: null });
});

test("text rozhodnutia číta appka; sken a súbor mimo priečinka ostanú neoverené", async () => {
  const root = await folder();
  const path = join(root, "r.pdf");
  await writeFile(path, await pdf([["99CdoPr/3/2026", "22. Posledný den tejto lehoty pripadol na 30. januára 2024 a", "1"], ["99CdoPr/3/2026", "žalobu podal v posledný den.", "2"], ["99CdoPr/3/2026", "23. Dovolanie je preto dôvodné.", "3"]]));
  const ok = await look(tools(found, async () => ({ savedPath: path })), ECLI, root);
  expect(ok).toMatchObject({ status: "found", citation: "99CdoPr/3/2026", lawTitle: "Najvyšší súd SR", date: "2026-05-20", sourceUrl: "https://www.nsud.sk/rozhodnutia/x/" });
  expect(ok.text).toBe("22. Posledný den tejto lehoty pripadol na 30. januára 2024 a žalobu podal v posledný den.\n23. Dovolanie je preto dôvodné.");
  await writeFile(path, await pdf([["22. Text."], []]));
  expect(await look(tools(found, async () => ({ savedPath: path })), ECLI, root)).toMatchObject({ status: "unavailable", text: null, sourceUrl: "https://www.nsud.sk/rozhodnutia/x/" });
  const elsewhere = join(await folder(), "r.pdf");
  await writeFile(elsewhere, await pdf([["22. Text."]]));
  expect((await look(tools(found, async () => ({ savedPath: elsewhere })), ECLI, root)).status).toBe("unavailable");
});

test("zalomené riadky PDF sú odsek, body a krátke riadky ostanú samostatné", () => {
  const long = "Súd prvej inštancie rozsudkom žalobe vyhovel a žalovanému uložil";
  expect(decisionText([`ROZSUDOK\n${long}\npovinnosť zaplatiť.\n2 2. Najvyšší súd uvádza, že dovolanie nie je v danej veci dôvodné\n30. januára 2024.`]))
    .toBe(`ROZSUDOK\n${long} povinnosť zaplatiť.\n2 2. Najvyšší súd uvádza, že dovolanie nie je v danej veci dôvodné 30. januára 2024.`);
});

test("spustí sa len zapnutý lokálny doplnok z Marketplace", () => {
  const entry = { type: "local", command: ["node", "/x/judikaty/scripts/run.mjs", "mcp"] };
  expect(decisionPluginLaunch(entry)).toEqual({ args: ["/x/judikaty/scripts/run.mjs", "mcp"], environment: {} });
  for (const value of [undefined, { ...entry, disabled: true }, { type: "remote", url: "https://example.com" }, { ...entry, command: ["bash", "/x/scripts/run.mjs"] }, { ...entry, command: ["node", "scripts/run.mjs"] }, { ...entry, command: ["node", "/x/other.js"] }])
    expect(decisionPluginLaunch(value)).toBeNull();
});

test("proces doplnku nedostane tajomstvá appky, po odpovedi skončí a pád nie je „nenašlo sa“", async () => {
  const root = await folder();
  await mkdir(join(root, "scripts"));
  const script = join(root, "scripts", "run.mjs");
  await writeFile(script, `
    import { createInterface } from "node:readline";
    import { writeFileSync } from "node:fs";
    writeFileSync(process.env.JUDIKATY_DATA_DIR + "/env.json", JSON.stringify({ names: Object.keys(process.env), pid: process.pid }));
    const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (method === "initialize") { process.stdout.write("nie je JSON\\n"); reply(id, {}); }
      if (method === "tools/call" && params.arguments.reference === "4Cdo/1/2020") process.exit(1);
      if (method === "tools/call") reply(id, { content: [{ type: "text", text: JSON.stringify({ matched: false, notes: ["No matching nsud decision was found."] }) }] });
    }`);
  const secret = "LEGALWORK_SYN_TOKEN";
  process.env[secret] = "synthetic";
  try {
    const launch = decisionPluginLaunch({ type: "local", command: ["node", script, "mcp"] })!;
    const run = async (reference: string) => {
      const data = await folder();
      const started = startDecisionTools("node", launch, data, AbortSignal.timeout(15_000));
      const status = (await look(started, reference, data)).status;
      await started.close();
      expect(await readdir(data)).toEqual(["env.json"]);
      const { names, pid } = JSON.parse(await readFile(join(data, "env.json"), "utf8"));
      expect(names).not.toContain(secret);
      expect(() => process.kill(pid, 0)).toThrow();
      return status;
    };
    expect(await run(ECLI)).toBe("decision_not_found");
    expect(await run("4Cdo/1/2020")).toBe("unavailable");
  } finally { delete process.env[secret]; }
});
