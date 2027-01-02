// LAWOSS: import datovej zprávy do prípadu. Syntetické ZFO, ISDS v pamäti.
import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Actor } from "../../types.js";
import { attachmentNames, importedInputId } from "./import.js";
import { connectedBox, deliveryZfo, harness, matter, messageZfo, type Harness } from "./test-support/fixtures.js";

const open: Harness[] = [];
afterEach(async () => { for (const h of open.splice(0)) { await h.dispose(); await rm(h.root, { recursive: true, force: true }); } });
async function start() { const h = await harness(); h.answer.signIn = "allow"; open.push(h); return h; }
const COLLABORATOR: Actor = { type: "remote", scope: "collaborator" };
const importPath = (box: string, id: string) => `/workspace/ws_ds/datove-schranky/${box}/zpravy/${id}/import`;

test("a message lands in the intake folder with its ZFO, delivery info, attachments and a Czech note, and gets a pending row", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  h.isds.messages.set("9001", messageZfo("9001", "Usnesení o nařízení jednání", [{ name: "usneseni.pdf", content: "PDF-A" }, { name: "pouceni.pdf", content: "PDF-B" }]));
  const receipt = deliveryZfo("9001");
  h.isds.delivery.set("9001", receipt);
  const result = await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } });
  expect(result.json).toEqual({
    status: "imported", inputId: "IN-001", register: "Spisy/2026-001/VSTUPY.md", folder: "Spisy/2026-001/00_K_zarazeni/IN-001", messageId: "9001",
    files: ["DS-TEST-9001.zfo", "DS-TEST-9001-dorucenka.zfo", "DS-TEST-9001-dorucenka.pdf", "usneseni.pdf", "pouceni.pdf", "zprava.md"], deliveryInfo: "saved", unreadableFiles: [],
  });
  const folder = join(h.clientDir, spis, "00_K_zarazeni", "IN-001");
  expect((await readdir(folder)).sort()).toEqual(["DS-TEST-9001-dorucenka.pdf", "DS-TEST-9001-dorucenka.zfo", "DS-TEST-9001.zfo", "pouceni.pdf", "usneseni.pdf", "zprava.md"]);
  expect(await readFile(join(folder, "usneseni.pdf"), "utf8")).toBe("PDF-A");
  expect(Buffer.from(await readFile(join(folder, "DS-TEST-9001.zfo"))).equals(Buffer.from(h.isds.messages.get("9001") ?? []))).toBe(true);
  expect(await readFile(join(folder, "DS-TEST-9001-dorucenka.zfo"))).toEqual(Buffer.from(receipt));
  expect((await readFile(join(folder, "DS-TEST-9001-dorucenka.pdf"))).subarray(0, 5).toString("ascii")).toBe("%PDF-");
  const note = await readFile(join(folder, "zprava.md"), "utf8");
  expect(note).toContain("## Události doručení\n\n- 2026-04-01T09:00:00.000+02:00 — EV5: Dodání zprávy\n- 2026-04-02T08:15:00.000+02:00 — EV11: Přihlášení oprávněné osoby");
  for (const expected of ["# Datová zpráva 9001", "**Věc:** Usnesení o nařízení jednání", "**Odesílatel:** Okresní soud Syntetický (soud001)",
    "**Doručeno:** 2026-04-02T08:15:00.000+02:00", "**Číslo jednací odesílatele:** 10 C 1/2026-15", "`usneseni.pdf` — příloha", "`DS-TEST-9001-dorucenka.zfo` — doručenka", "`DS-TEST-9001-dorucenka.pdf` — doručenka (PDF opis)", "neověřeno"]) expect(note).toContain(expected);
  const register = await readFile(join(h.clientDir, spis, "VSTUPY.md"), "utf8");
  expect(register).toMatch(/\| IN-001 \| \S+ \| datová schránka \| 00_K_zarazeni\/IN-001\/DS-TEST-9001\.zfo \| pending \| \|/);
});

test("the imported note uses the matching receipt when the original predates acceptance", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  const accepted = "2026-04-02T08:15:00.000+02:00";
  const original = messageZfo("8001", "Podání", [{ name: "podani.pdf", content: "PDF" }], { accepted: false });
  h.isds.messages.set("8001", original);
  h.isds.delivery.set("8001", deliveryZfo("8001", { accepted }));
  const result = await h.call("POST", importPath(box, "8001"), { actor: COLLABORATOR, body: { spis, smer: "odeslane" } });
  expect(result.status).toBe(200);
  const folder = join(h.clientDir, spis, "00_K_zarazeni", "IN-001");
  const note = await readFile(join(folder, "zprava.md"), "utf8");
  expect(note).toContain(`**Doručeno:** ${accepted}`);
  expect(note).toContain("**Stav:** Doručena přihlášením");
  expect(await readFile(join(folder, "DS-TEST-8001.zfo"))).toEqual(Buffer.from(original));
});

test("importing the same message again changes nothing and returns the existing input", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  h.isds.messages.set("9001", messageZfo("9001", "Usnesení", [{ name: "usneseni.pdf", content: "PDF-A" }]));
  await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } });
  const registerBefore = await readFile(join(h.clientDir, spis, "VSTUPY.md"), "utf8");
  const downloadsBefore = h.isds.calls.filter((call) => call.startsWith("downloadSignedMessage")).length;
  h.answer.signIn = "deny";
  const again = await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn"]);
  expect(again.json).toEqual({ status: "already_imported", inputId: "IN-001", register: "Spisy/2026-001/VSTUPY.md" });
  expect(await readFile(join(h.clientDir, spis, "VSTUPY.md"), "utf8")).toBe(registerBefore);
  expect(await readdir(join(h.clientDir, spis, "00_K_zarazeni"))).toEqual(["IN-001"]);
  expect(h.isds.calls.filter((call) => call.startsWith("downloadSignedMessage")).length).toBe(downloadsBefore);
});

test("two imports of one message at the same time register it once", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  h.isds.messages.set("9001", messageZfo("9001", "Usnesení", [{ name: "a.pdf", content: "A" }]));
  const results = await Promise.all([1, 2].map(() => h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } })));
  expect(results.map((result) => Reflect.get(Object(result.json), "status")).sort()).toEqual(["already_imported", "imported"]);
  expect((await readFile(join(h.clientDir, spis, "VSTUPY.md"), "utf8")).match(/DS-TEST-9001\.zfo/g)).toHaveLength(1);
});

test("a missing delivery info is recorded, not fatal; the next message continues the numbering after existing rows", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  await writeFile(join(h.clientDir, spis, "VSTUPY.md"), "# Vstupy\n\n| ID | Přijato | Zdroj | Originál | Stav | Výsledné záznamy |\n|---|---|---|---|---|---|\n| IN-004 | 2026-03-01T10:00:00+01:00 | ruční vložení (LAWOSS) | 00_K_zarazeni/IN-004/smlouva.pdf | processed | D-001 |\n");
  h.isds.messages.set("9002", messageZfo("9002", "Výzva", [{ name: "vyzva.pdf", content: "V" }]));
  const result = await h.call("POST", importPath(box, "9002"), { actor: COLLABORATOR, body: { spis } });
  expect(result.json).toMatchObject({ status: "imported", inputId: "IN-005", deliveryInfo: "unavailable" });
  const note = await readFile(join(h.clientDir, spis, "00_K_zarazeni", "IN-005", "zprava.md"), "utf8");
  expect(note).toContain("Doručenka pro tuto zprávu není k dispozici.");
  expect(note).not.toContain("## Události doručení");
  const register = await readFile(join(h.clientDir, spis, "VSTUPY.md"), "utf8");
  expect(register).toContain("| IN-004 | 2026-03-01T10:00:00+01:00 | ruční vložení (LAWOSS) | 00_K_zarazeni/IN-004/smlouva.pdf | processed | D-001 |");
  expect(register).toContain("00_K_zarazeni/IN-005/DS-TEST-9002.zfo");
});

test.each([
  ["another message's receipt", () => deliveryZfo("9002")],
  ["a message in place of its receipt", () => messageZfo("9001", "Jiný dokument", [])],
])("import preserves the message and marks its receipt unavailable when the service returns %s", async (_label, wrongReceipt) => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  const primary = messageZfo("9001", "Výzva", [{ name: "vyzva.pdf", content: "V" }]);
  h.isds.messages.set("9001", primary);
  h.isds.delivery.set("9001", wrongReceipt());
  const result = await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } });
  expect(result.json).toMatchObject({ status: "imported", inputId: "IN-001", deliveryInfo: "unavailable",
    files: ["DS-TEST-9001.zfo", "vyzva.pdf", "zprava.md"] });
  const folder = join(h.clientDir, spis, "00_K_zarazeni", "IN-001");
  expect(await readFile(join(folder, "DS-TEST-9001.zfo"))).toEqual(Buffer.from(primary));
  expect(await readdir(folder)).not.toContain("DS-TEST-9001-dorucenka.zfo");
  expect(await readdir(folder)).not.toContain("DS-TEST-9001-dorucenka.pdf");
  const note = await readFile(join(folder, "zprava.md"), "utf8");
  expect(note).toContain("Doručenka pro tuto zprávu není k dispozici.");
  expect(note).not.toContain("## Události doručení");
});

test("a delivery receipt cannot replace the requested original message even when their IDs match", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  h.isds.messages.set("9001", deliveryZfo("9001"));
  expect(await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } }))
    .toMatchObject({ status: 502, json: { code: "data_box_malformed_response" } });
  expect(h.isds.calls).not.toContain("downloadSignedDeliveryInfo:9001");
  expect(await readdir(join(h.clientDir, spis))).toEqual(["spis.md"]);
});

test("sender-chosen file names cannot leave the input folder or replace the import's own files", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  h.isds.messages.set("9003", messageZfo("9003", "Nebezpečné názvy", [
    { name: "../../../unik.pdf", content: "1" }, { name: "..\\..\\windows.pdf", content: "2" }, { name: "zprava.md", content: "3", mimeType: "text/plain" },
    { name: "DS-TEST-9003.zfo", content: "4" }, { name: "priloha.pdf", content: "5" }, { name: "PRILOHA.pdf", content: "6" },
  ]));
  const result = await h.call("POST", importPath(box, "9003"), { actor: COLLABORATOR, body: { spis } });
  expect(result.status).toBe(200);
  const folder = join(h.clientDir, spis, "00_K_zarazeni", "IN-001");
  expect((await readdir(folder)).sort()).toEqual(["DS-TEST-9003 (2).zfo", "DS-TEST-9003.zfo", "PRILOHA (2).pdf", "priloha.pdf", "unik.pdf", "windows.pdf", "zprava (2).md", "zprava.md"].sort());
  expect(await readFile(join(folder, "zprava.md"), "utf8")).toContain("# Datová zpráva 9003");
  expect(await readFile(join(folder, "zprava (2).md"), "utf8")).toBe("3");
  expect(await readFile(join(folder, "unik.pdf"), "utf8")).toBe("1");
  expect(await readdir(h.root)).not.toContain("unik.pdf");
  expect(await readdir(h.clientDir)).toEqual(["Spisy"]);
});

test("an input folder that already exists is never written into", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  const leftover = join(h.clientDir, spis, "00_K_zarazeni", "IN-001");
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, "DS-TEST-9001.zfo"), "cizí soubor");
  h.isds.messages.set("9001", messageZfo("9001", "Usnesení", [{ name: "a.pdf", content: "A" }]));
  const result = await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } });
  expect(result.json).toMatchObject({ status: "imported", inputId: "IN-002", folder: "Spisy/2026-001/00_K_zarazeni/IN-002" });
  expect(await readFile(join(leftover, "DS-TEST-9001.zfo"), "utf8")).toBe("cizí soubor");
  expect(await readdir(leftover)).toEqual(["DS-TEST-9001.zfo"]);
});

test("an import that fails before its register row is written leaves no input folder behind", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  const inbox = join(h.clientDir, spis, "00_K_zarazeni");
  await mkdir(inbox, { recursive: true });
  h.isds.messages.set("9001", messageZfo("9001", "Usnesení", [{ name: "a.pdf", content: "A" }]));
  // The case folder cannot take VSTUPY.md, while the intake folder still takes the files.
  await chmod(join(h.clientDir, spis), 0o555);
  try {
    await expect(h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } })).rejects.toThrow();
  } finally {
    await chmod(join(h.clientDir, spis), 0o755);
  }
  expect(await readdir(inbox)).toEqual([]);
  expect((await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } })).json).toMatchObject({ status: "imported", inputId: "IN-001" });
});

test("the working profile decides the intake folder; a case outside the client's folder is refused", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  await writeFile(join(h.clientDir, spis, "PRACOVNY-PROFIL.md"), `---\ntype: working-profile\nfolders: ["Prichozi","Posta"]\nfolder_roles: {"inbox":"Prichozi","correspondence":"Posta"}\ndocument_naming: "{date}_{description}_v{version}"\n---\n`);
  h.isds.messages.set("9001", messageZfo("9001", "Usnesení", [{ name: "a.pdf", content: "A" }]));
  expect((await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis } })).json).toMatchObject({ folder: "Spisy/2026-001/Prichozi/IN-001" });
  expect(await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis: "../jinde" } })).toMatchObject({ status: 400, json: { code: "invalid_path" } });
  expect(await h.call("POST", importPath(box, "9001"), { actor: COLLABORATOR, body: { spis: "Spisy/neexistuje" } })).toMatchObject({ status: 404, json: { code: "data_box_matter_not_found" } });
  expect((await h.call("POST", importPath(box, "abc"), { actor: COLLABORATOR, body: { spis } })).status).toBe(400);
});

test("an unknown message is reported and leaves no folder or row behind", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  expect(await h.call("POST", importPath(box, "4040"), { actor: COLLABORATOR, body: { spis } })).toMatchObject({ status: 404, json: { code: "data_box_not_found" } });
  expect(await readdir(join(h.clientDir, spis))).toEqual(["spis.md"]);
});

test("a just-sent message ISDS has not delivered yet asks to try again later and leaves nothing behind", async () => {
  const h = await start();
  const box = await connectedBox(h), spis = await matter(h);
  h.isds.messages.set("7001", messageZfo("7001", "Žaloba", []));
  h.isds.failNext("downloadSignedMessage:sent:7001", { kind: "not_delivered_yet", message: "Zpráva dosud nebyla dodána do schránky příjemce." });
  expect(await h.call("POST", importPath(box, "7001"), { actor: COLLABORATOR, body: { spis, smer: "odeslane" } }))
    .toMatchObject({ status: 409, json: { code: "data_box_not_delivered_yet" } });
  expect(await readdir(join(h.clientDir, spis))).toEqual(["spis.md"]);
});

test("the import marker is found wherever the lawyer moved the ZFO, and only for that message", () => {
  const register = [
    "| ID | Přijato | Zdroj | Originál | Stav | Výsledné záznamy |", "|---|---|---|---|---|---|",
    "| IN-001 | 2026-04-01T09:00:00+02:00 | datová schránka | 01_Podklady/DS-9001.zfo | processed | D-001 |",
    "| IN-002 | 2026-04-01T09:00:00+02:00 | datová schránka | [DS-90011.zfo](./00_K_zarazeni/IN-002/DS-90011.zfo) | pending | |",
    "| IN-003 | 2026-04-01T09:00:00+02:00 | ruční vložení (LAWOSS) | poznamka-k-DS-9002.zfo.pdf | pending | |",
  ].join("\n");
  expect(importedInputId(register, "DS-9001.zfo")).toBe("IN-001");
  expect(importedInputId(register, "DS-90011.zfo")).toBe("IN-002");
  expect(importedInputId(register, "DS-9002.zfo")).toBeNull();
  expect(importedInputId(register, "DS-TEST-9001.zfo")).toBeNull();
});

test("attachment names are made unique without regard to letter case", () => {
  expect(attachmentNames([{ name: "a.pdf" }, { name: "A.pdf" }, { name: "a.pdf" }, { name: "bez-pripony" }], ["zprava.md"]))
    .toEqual(["a.pdf", "A (2).pdf", "a (3).pdf", "bez-pripony"]);
});
