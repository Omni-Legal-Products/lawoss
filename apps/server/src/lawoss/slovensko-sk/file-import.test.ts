// LAWOSS #727: súbor stiahnutý v Chrome zo slovensko.sk sa uloží do spisu ako nový vstup. Syntetické dáta.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError } from "../../errors.js";
import { downloadFileName, importDownloadedFile } from "./file-import.js";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), "lawoss-upvs-dl-")); dirs.push(dir); return dir; };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const code = (error: unknown) => error instanceof ApiError ? error.code : String(error);

async function setup() {
  const root = await temp();
  const downloads = join(root, "Downloads");
  await mkdir(downloads, { recursive: true });
  await mkdir(join(root, "Klient", "2026-001", "00_na_zatriedenie"), { recursive: true });
  const file = join(downloads, "SYN uznesenie.pdf");
  await writeFile(file, "%PDF-SYN");
  return { root, client: join(root, "Klient"), file };
}

test("a confirmed download goes through the shared core: IN-001, stiahnute.md, one row, duplicates recognized", async () => {
  const { client, file } = await setup();
  const result = await importDownloadedFile({ root: client, matter: "2026-001", path: file, sha256: hash("%PDF-SYN"), host: "www.slovensko.sk" });
  expect(result).toMatchObject({ status: "imported", inputId: "IN-001", register: "2026-001/VSTUPY.md", folder: "2026-001/00_na_zatriedenie/IN-001" });
  const folder = join(client, "2026-001", "00_na_zatriedenie", "IN-001");
  expect((await readdir(folder)).sort()).toEqual(["SYN uznesenie.pdf", "stiahnute.md"]);
  expect(await readFile(join(folder, "SYN uznesenie.pdf"), "utf8")).toBe("%PDF-SYN");
  const note = await readFile(join(folder, "stiahnute.md"), "utf8");
  expect(note).toContain(hash("%PDF-SYN"));
  expect(note).toContain("www.slovensko.sk");
  const register = await readFile(join(client, "2026-001", "VSTUPY.md"), "utf8");
  expect(register).toContain(`schránka slovensko.sk, stiahnuté (SHA-256 ${hash("%PDF-SYN").slice(0, 16)})`);
  expect(await readFile(file, "utf8")).toBe("%PDF-SYN");

  const second = await importDownloadedFile({ root: client, matter: "2026-001", path: file, sha256: hash("%PDF-SYN"), host: "nove.slovensko.sk" });
  expect(second).toMatchObject({ status: "already_imported", inputId: "IN-001" });
});

test("a changed file, a link, a foreign host or a case outside the client are refused before writing", async () => {
  const { root, client, file } = await setup();
  const attempt = (extra: Partial<Parameters<typeof importDownloadedFile>[0]>) =>
    importDownloadedFile({ root: client, matter: "2026-001", path: file, sha256: hash("%PDF-SYN"), host: "www.slovensko.sk", ...extra }).catch(code);
  expect(await attempt({ sha256: hash("iné") })).toBe("slovensko_sk_download_changed");
  expect(await attempt({ host: "slovensko.sk.example.com" })).toBe("slovensko_sk_download_host");
  expect(await attempt({ path: "Downloads/SYN uznesenie.pdf" })).toBe("slovensko_sk_download_path");
  const link = join(root, "Downloads", "odkaz.pdf");
  await symlink(file, link);
  expect(await attempt({ path: link })).toBe("slovensko_sk_download_missing");
  expect(await attempt({ matter: "../" })).not.toBe("imported");
  expect(await readdir(join(client, "2026-001", "00_na_zatriedenie"))).toEqual([]);
});

test("download names keep one safe path segment", () => {
  expect(downloadFileName("/Users/x/Downloads/a|b`c.pdf")).toBe("a b c.pdf");
  expect(downloadFileName("../..")).toBe("priloha");
  expect(downloadFileName("C:\\Users\\x\\Downloads\\.skryty.pdf")).toBe("skryty.pdf");
  expect(downloadFileName("/x/stiahnute.md")).toBe("priloha");
  expect(downloadFileName(`${"x".repeat(300)}.pdf`)).toHaveLength(180);
  expect(downloadFileName(`${"x".repeat(300)}.pdf`).endsWith(".pdf")).toBe(true);
});
