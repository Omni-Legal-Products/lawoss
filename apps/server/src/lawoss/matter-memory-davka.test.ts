// LAWOSS (MČ 21. 12. 2026): založenie prípadu do pamäte jednou kartou (`kind: "batch"`, nástroj `lawoss_memory_write_many`).
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { readMatterMemoryForChat, writeMemoryBatchForChat } from "./matter-memory.js";

const D = "2026-12-21";
const record = (id: string, type: string, title: string, truth: string, extra = "", layer = "L2") =>
  `---\nokf: 1\nid: ${id}\ntype: ${type}\ntitle: ${title}\ndescription: SYN\nlayer: ${layer}\njurisdiction: sk\nstatus: active\ncreated: ${D}\nupdated: ${D}\n${extra}---\n\n## Truth\n\n${truth}\n\n## History\n\n- ${D} — založené\n`;
const SOURCES = `sources:\n  - id: zmluva\n    title: Zmluva SYN\n    resource: 01_Podklady/zmluva.pdf\n`;
const RECORDS = [
  record("S-001", "subject", "SYN Dodávateľ s. r. o.", "Klient.", "role: client\nperson_type: legal_person\n"),
  record("S-002", "subject", "SYN Odberateľ a. s.", "Protistrana.", "role: counterparty\nperson_type: legal_person\n"),
  record("M-001", "matter", "Spor o úhradu SYN", "Klient žiada úhradu faktúry.", "parties: [S-001, S-002]\n"),
  record("C-001", "claim", "Tovar bol dodaný", "Klient tvrdí, že tovar dodal.", `claimed_by: S-001\nclaimed_at: ${D}\nproof_status: unproven\n${SOURCES}`),
];

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.(); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-memory-davka-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const client = async (name: string) => {
    const dir = join(root, name), matter = join(dir, "Spisy", "M001");
    await mkdir(matter, { recursive: true });
    await writeFile(join(dir, "client.md"), "---\ntype: klient\n---\n");
    await writeFile(join(matter, "matter.md"), "---\ntitle: Spor o úhradu SYN\njurisdiction: sk\n---\n");
    return { dir, matter };
  };
  const k1 = await client("K1"), k2 = await client("K2");
  const workspace = (id: string, path: string): WorkspaceInfo => ({ id, name: id, path, preset: "starter", workspaceType: "local" });
  const own = workspace("ws_k1", k1.dir);
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture-host", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [own, workspace("ws_k2", k2.dir)], authorizedRoots: [root], readOnly: false, startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  const send = (body: Record<string, unknown>) => writeMemoryBatchForChat(config, own, { kind: "batch", matter: k1.matter, records: RECORDS, reason: "Založenie prípadu", ...body }, async () => []);
  return { root, k1, k2, config, own, send };
}

const files = async (dir: string) => (await readdir(dir, { recursive: true })).sort();
const code = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error && typeof error === "object" && "code" in error ? String(error.code) : String(error));
const message = (promise: Promise<unknown>) => promise.then(() => "", (error: unknown) => error instanceof Error ? error.message : String(error));

test("štyri záznamy odkazujúce na seba: jeden náhľad nič nezapíše, schválenie zapíše všetky a obnoví prehľady", async () => {
  const f = await fixture(), before = await files(f.root);
  const preview = await f.send({});
  if (!("records" in preview)) throw new Error("not a preview");
  expect(preview.case).toBe("Spor o úhradu SYN");
  expect(preview.records.map((item) => item.title)).toEqual(["SYN Dodávateľ s. r. o.", "SYN Odberateľ a. s.", "Spor o úhradu SYN", "Tovar bol dodaný"]);
  expect(preview.records[0]?.target).toStartWith("Spisy/M001/memory/S-001");
  expect(preview.records[3]?.fields.some((field) => field.startsWith("claimed_by:"))).toBe(true);
  expect(preview.projections).toEqual(["Spisy/M001/memory/index.md", "Spisy/M001/memory/log.md"]);
  expect(await files(f.root)).toEqual(before);

  const written = await f.send({ apply: true, approved: preview.approved });
  expect(written).toMatchObject({ status: "written", ids: ["S-001", "S-002", "M-001", "C-001"], targets: preview.records.map((item) => item.target) });
  // Presne súbory z karty, nič navyše (ani zámok, ani dočasný súbor).
  const added = (await files(f.root)).filter((path) => !before.includes(path));
  expect(added).toEqual(["K1/Spisy/M001/memory", ...[...written.status === "written" && "targets" in written ? written.targets : [], ...preview.projections].map((path) => `K1/${path}`)].sort());
  const index = await readFile(join(f.k1.matter, "memory", "index.md"), "utf8");
  for (const id of ["S-001", "S-002", "M-001", "C-001"]) expect(index).toContain(id);
  const read = await readMatterMemoryForChat(f.config, f.own, { action: "read", matter: f.k1.matter }, async () => []);
  expect(read.complete).toBe(true);
  // To isté schválenie sa nedá použiť druhýkrát.
  expect(await code(f.send({ apply: true, approved: preview.approved }))).toBe("memory_write_refused");
});

test("chybná dávka sa odmietne pred kartou a celá: odkaz na neexistujúci záznam, rovnaké ID, L1, chýbajúce pole", async () => {
  const f = await fixture(), before = await files(f.root);
  expect(await message(f.send({ records: [RECORDS[0], RECORDS[3]?.replace("claimed_by: S-001", "claimed_by: S-009")] }))).toContain("S-009");
  expect(await message(f.send({ records: [RECORDS[0], RECORDS[0]] }))).toContain("S-001");
  expect(await message(f.send({ records: [RECORDS[0], record("L-001", "lesson", "Poučenie SYN", "Text.", "", "L1")] }))).toContain("L-001");
  expect(await message(f.send({ records: [RECORDS[0], RECORDS[3]?.replace("title: Tovar bol dodaný\n", "")] }))).toContain("Record 2 of 2");
  expect(await code(f.send({ records: [RECORDS[0]] }))).toBe("memory_arguments");
  expect(await code(f.send({ records: Array.from({ length: 21 }, () => RECORDS[0]) }))).toBe("memory_arguments");
  expect(await files(f.root)).toEqual(before);
});

test("hranica klienta: cudzí prípad, pamäť ako odkaz a neschválená alebo zmenená dávka nič nezapíšu", async () => {
  const f = await fixture();
  expect(await code(f.send({ matter: f.k2.matter }))).toBe("memory_folder_not_own");
  const preview = await f.send({});
  if (!("records" in preview)) throw new Error("not a preview");
  expect(await code(f.send({ apply: true }))).toBe("memory_write_changed");
  expect(await code(f.send({ apply: true, approved: preview.approved, records: RECORDS.map((text) => text.replace("Klient žiada úhradu", "Klient žiada vrátenie")) }))).toBe("memory_write_changed");
  await mkdir(join(f.k2.matter, "memory"));
  await symlink(join(f.k2.matter, "memory"), join(f.k1.matter, "memory"));
  expect(await code(f.send({}))).toBe("memory_folder_not_own");
  expect(await readdir(join(f.k2.matter, "memory"))).toEqual([]);
});

test("zlyhanie uprostred zápisu odstráni už založené záznamy", async () => {
  const f = await fixture();
  // ID dlhšie než povolí názov súboru: náhľad prejde, zápis zlyhá až po dvoch zapísaných záznamoch.
  const long = `M-${"1".repeat(400)}`, records = [RECORDS[0], RECORDS[1], record(long, "matter", "SYN", "Text.")];
  const preview = await f.send({ records });
  if (!("records" in preview)) throw new Error("not a preview");
  expect(await code(f.send({ records, apply: true, approved: preview.approved }))).toBe("memory_write_refused");
  expect(await readdir(join(f.k1.matter, "memory"))).toEqual([]);
});
