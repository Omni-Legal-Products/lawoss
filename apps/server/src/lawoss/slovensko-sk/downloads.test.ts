// LAWOSS #729: prílohy stiahnuté zo slovensko.sk (Safari) do spisu. Syntetický priečinok Stiahnuté a pôvod.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError } from "../../errors.js";
import { bplistStrings, importDownload, importedDownloadId, listMailboxDownloads, mailboxSourceHost, type WhereFromsReader } from "./downloads.js";

// `plistlib.dumps([...], fmt=FMT_BINARY)`: what macOS stores in kMDItemWhereFroms.
const MAILBOX = Buffer.from("62706c6973743030a201025f104368747470733a2f2f73636872616e6b612e736c6f76656e736b6f2e736b2f6170692f6d6573736167652f366161612f6f626a6563742f363665622f646f776e6c6f61645f103a68747470733a2f2f73636872616e6b612e736c6f76656e736b6f2e736b2f466f726d436f6e7374727563746f722f44656661756c742e61737078080b51000000000000010100000000000000030000000000000000000000000000008e", "hex");
const ELSEWHERE = Buffer.from("62706c6973743030a1015f101968747470733a2f2f6578616d706c652e636f6d2f782e706466080a0000000000000101000000000000000200000000000000000000000000000026", "hex");
const UNICODE = Buffer.from("62706c6973743030a1016f101a00680074007400700073003a002f002f007300630068007200e1006e006b0061002e006500780061006d0070006c0065002f017e080a0000000000000101000000000000000200000000000000000000000000000041", "hex");

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), "lawoss-upvs-dl-")); dirs.push(dir); return dir; };

/** Origin per file name, like xattr would report it; files not listed have none. */
const readerFor = (origins: Record<string, Buffer>): WhereFromsReader => async path => origins[path.split(/[\\/]/).pop() ?? ""] ?? null;

async function setup() {
  const base = await temp();
  const downloads = join(base, "Downloads"), root = join(base, "Klient");
  await mkdir(downloads); await mkdir(join(root, "2026-001", "00_na_zatriedenie"), { recursive: true });
  return { downloads, root };
}

test("binary plist strings are read, ASCII and UTF-16, and garbage yields nothing", () => {
  expect(bplistStrings(MAILBOX)).toEqual(["https://schranka.slovensko.sk/api/message/6aaa/object/66eb/download", "https://schranka.slovensko.sk/FormConstructor/Default.aspx"]);
  expect(bplistStrings(UNICODE)).toEqual(["https://schránka.example/ž"]);
  expect(bplistStrings(Buffer.from("not a plist at all, just some bytes here"))).toEqual([]);
  expect(bplistStrings(MAILBOX.subarray(0, 50))).toEqual([]);
});

test("only https slovensko.sk and its subdomains count as origin", () => {
  expect(mailboxSourceHost(["https://schranka.slovensko.sk/x"])).toBe("schranka.slovensko.sk");
  expect(mailboxSourceHost(["https://example.com/", "https://www.slovensko.sk/"])).toBe("www.slovensko.sk");
  expect(mailboxSourceHost(["http://schranka.slovensko.sk/x", "https://slovensko.sk.example.com/", "https://notslovensko.sk/", "nonsense"])).toBeNull();
});

test("the list shows recent regular files from slovensko.sk, newest first, and nothing else", async () => {
  const { downloads } = await setup();
  const now = new Date("2026-12-14T18:00:00Z");
  for (const name of ["mesVypis.asice", "uznesenie.pdf", "faktura.pdf", "stare.pdf", ".skryte.pdf"]) await writeFile(join(downloads, name), name);
  await utimes(join(downloads, "mesVypis.asice"), now, new Date("2026-12-14T17:00:00Z"));
  await utimes(join(downloads, "uznesenie.pdf"), now, new Date("2026-12-14T16:00:00Z"));
  await utimes(join(downloads, "stare.pdf"), now, new Date("2026-10-01T00:00:00Z"));
  await mkdir(join(downloads, "priecinok.pdf"));
  await symlink(join(downloads, "uznesenie.pdf"), join(downloads, "odkaz.pdf"));
  const readWhereFroms = readerFor({ "mesVypis.asice": MAILBOX, "uznesenie.pdf": MAILBOX, "faktura.pdf": ELSEWHERE, "stare.pdf": MAILBOX, ".skryte.pdf": MAILBOX, "odkaz.pdf": MAILBOX, "priecinok.pdf": MAILBOX });
  const listed = await listMailboxDownloads({ folder: downloads, readWhereFroms, now });
  expect(listed.map(file => file.name)).toEqual(["mesVypis.asice", "uznesenie.pdf"]);
  expect(listed[0]).toMatchObject({ size: 14, sourceHost: "schranka.slovensko.sk", modifiedAt: "2026-12-14T17:00:00.000Z" });
  expect(await listMailboxDownloads({ folder: join(downloads, "chyba"), readWhereFroms, now })).toEqual([]);
});

test("saving copies the file into a new input folder with a note and a pending row, and the same bytes are recognised", async () => {
  const { downloads, root } = await setup();
  await writeFile(join(downloads, "mesVypis-012024.asice"), "ASICE-BYTES");
  const readWhereFroms = readerFor({ "mesVypis-012024.asice": MAILBOX, "kopia.asice": MAILBOX });
  const sha = createHash("sha256").update("ASICE-BYTES").digest("hex");
  const result = await importDownload({ folder: downloads, name: "mesVypis-012024.asice", root, matter: "2026-001", readWhereFroms, now: new Date("2026-12-14T18:00:00Z") });
  expect(result).toMatchObject({ status: "imported", inputId: "IN-001", register: "2026-001/VSTUPY.md", folder: "2026-001/00_na_zatriedenie/IN-001" });
  const folder = join(root, "2026-001", "00_na_zatriedenie", "IN-001");
  expect((await readdir(folder)).sort()).toEqual(["mesVypis-012024.asice", "stiahnute.md"]);
  expect(await readFile(join(folder, "mesVypis-012024.asice"), "utf8")).toBe("ASICE-BYTES");
  expect(await readFile(join(downloads, "mesVypis-012024.asice"), "utf8")).toBe("ASICE-BYTES");
  const note = await readFile(join(folder, "stiahnute.md"), "utf8");
  expect(note).toContain(`**SHA-256:** \`${sha}\``);
  expect(note).toContain("schranka.slovensko.sk");
  const register = await readFile(join(root, "2026-001", "VSTUPY.md"), "utf8");
  expect(register).toContain(`| IN-001 |`);
  expect(register).toContain(`schránka slovensko.sk, stiahnuté (SHA-256 ${sha.slice(0, 16)})`);
  expect(register).toContain("00_na_zatriedenie/IN-001/mesVypis-012024.asice | pending");
  expect(importedDownloadId(register, sha)).toBe("IN-001");

  await writeFile(join(downloads, "kopia.asice"), "ASICE-BYTES");
  expect(await importDownload({ folder: downloads, name: "kopia.asice", root, matter: "2026-001", readWhereFroms }))
    .toEqual({ status: "already_imported", inputId: "IN-001", register: "2026-001/VSTUPY.md" });
  expect(await readdir(join(root, "2026-001", "00_na_zatriedenie"))).toEqual(["IN-001"]);
});

test("files without slovensko.sk origin, links, paths and missing files are refused before anything is written", async () => {
  const { downloads, root } = await setup();
  await writeFile(join(downloads, "faktura.pdf"), "X");
  await writeFile(join(downloads, "cudzie.pdf"), "Y");
  await symlink(join(downloads, "faktura.pdf"), join(downloads, "odkaz.pdf"));
  const readWhereFroms = readerFor({ "faktura.pdf": ELSEWHERE, "odkaz.pdf": MAILBOX, "cudzie.pdf": MAILBOX });
  const code = (name: string) => importDownload({ folder: downloads, name, root, matter: "2026-001", readWhereFroms })
    .then(() => "imported", (error: unknown) => (error instanceof ApiError ? error.code : String(error)));
  expect(await code("faktura.pdf")).toBe("slovensko_sk_download_refused");
  expect(await code("odkaz.pdf")).toBe("slovensko_sk_download_refused");
  expect(await code("../Klient/2026-001/VSTUPY.md")).toBe("slovensko_sk_download_refused");
  expect(await code(".DS_Store")).toBe("slovensko_sk_download_refused");
  expect(await code("chyba.pdf")).toBe("slovensko_sk_download_not_found");
  expect(await readdir(join(root, "2026-001", "00_na_zatriedenie"))).toEqual([]);
  expect(await importDownload({ folder: downloads, name: "cudzie.pdf", root, matter: "neexistuje", readWhereFroms }).catch((error: unknown) => error instanceof ApiError && error.code))
    .toBe("slovensko_sk_matter_not_found");
});

test("the shared save refuses unsafe names and oversized bytes, so another caller (the Chrome extension) cannot widen it", async () => {
  const { root } = await setup();
  const { saveDownloadedFile, MAX_DOWNLOAD_BYTES } = await import("./downloads.js");
  const code = (name: string, bytes = Buffer.from("x")) => saveDownloadedFile({ root, matter: "2026-001", name, bytes, sourceHost: "schranka.slovensko.sk" })
    .then(result => result.status, (error: unknown) => (error instanceof ApiError ? error.code : String(error)));
  expect(await code("../VSTUPY.md")).toBe("slovensko_sk_download_refused");
  expect(await code("stiahnute.md")).toBe("slovensko_sk_download_refused");
  expect(await code("velky.pdf", Buffer.alloc(MAX_DOWNLOAD_BYTES + 1))).toBe("slovensko_sk_download_refused");
  expect(await code("ok.pdf")).toBe("imported");
});
