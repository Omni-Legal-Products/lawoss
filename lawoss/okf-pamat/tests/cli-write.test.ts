import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { runAsHost } from "./host-write.ts";
import { serializeRecord, parseRecord } from "../src/record.ts";
import { newRecord, MEMORY_DIR, authorize, planWrite, ApprovalRequiredError } from "../src/index.ts";
import type { OkfRecord } from "../src/record.ts";

function spis(): string {
  const dir = mkdtempSync(join(tmpdir(), "okf-write-"));
  mkdirSync(join(dir, MEMORY_DIR));
  writeFileSync(join(dir, "_STATUS.md"), "# Status\n");
  return dir;
}

function rozhodnutie(over: Partial<OkfRecord> = {}): OkfRecord {
  return {
    ...newRecord({
      id: "D-001", type: "decision", jurisdiction: "cz",
      title: "Nenapadat prislusnost", description: "zdrzeni prevazuje",
      created: "2026-09-01", updated: "2026-09-01", truth: "Nenapadame.",
      timeline: [{ date: "2026-09-01", text: "rozhodnuto" }],
    }),
    ...over,
  };
}

function poucenie(over: Partial<OkfRecord> = {}): OkfRecord {
  return {
    ...newRecord({
      id: "L-001", type: "lesson", jurisdiction: "cz",
      title: "Prislusnost overovat pred podanim", description: "poucenie do praxe",
      created: "2026-09-01", updated: "2026-09-01", truth: "Overit sidlo pred podanim.",
      timeline: [{ date: "2026-09-01", text: "vzniklo z veci" }],
    }),
    ...over,
  };
}

/** Uloží navrhovaný stav záznamu do súboru, ktorý dostane CLI. */
function navrh(dir: string, r: OkfRecord): string {
  const path = join(dir, "navrh.md");
  writeFileSync(path, serializeRecord(r));
  return path;
}

/** Záznamy, nie projekcie: od koord. #121 zápis obnoví aj index.md a log.md. */
const pocet = (dir: string) => readdirSync(join(dir, MEMORY_DIR)).filter((f) => f.endsWith(".md") && f !== "index.md" && f !== "log.md").length;

// --- náhľad ---

test("write bez --apply vypise diff a nic nezapise", () => {
  const dir = spis();
  const r = runCli(["write", dir, "--file", navrh(dir, rozhodnutie()), "--reason", "nove rozhodnutie"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /D-001/);
  assert.match(r.out, /dry-run/i);
  assert.equal(pocet(dir), 0, "náhľad nesmie nič zapísať");
});

test("nahlad povie, ze zapis bude vyzadovat schvalenie", () => {
  const dir = spis();
  const r = runCli(["write", dir, "--file", navrh(dir, poucenie()), "--reason", "povysenie"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /schválen/i);
  assert.match(r.out, /L1/);
});

// --- zápis do L2 ---

test("write --apply zapise L2 zaznam bez schvalenia", () => {
  const dir = spis();
  const r = runCli(["write", dir, "--file", navrh(dir, rozhodnutie()), "--reason", "nove", "--apply"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(pocet(dir), 1);
});

test("write --apply prijme navrh s CRLF z Windows a zapise ho s LF", () => {
  const dir = spis();
  const path = join(dir, "navrh.md");
  writeFileSync(path, serializeRecord(rozhodnutie()).replace(/\n/g, "\r\n"));
  const r = runCli(["write", dir, "--file", path, "--reason", "nove", "--apply"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(pocet(dir), 1);
  const written = readdirSync(join(dir, MEMORY_DIR)).find((f) => f.endsWith(".md"))!;
  assert.equal(readFileSync(join(dir, MEMORY_DIR, written), "utf8").includes("\r"), false);
});

// --- human gate ---

test("zapis do L1 bez schvalenia skonci chybou a povie, co chyba", () => {
  const dir = spis();
  const r = runCli(["write", dir, "--file", navrh(dir, poucenie()), "--reason", "povysenie", "--apply"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /schválenie advokáta/);
  assert.match(r.out, /Ukáž návrh advokátovi/);
  assert.equal(pocet(dir), 0, "odmietnutý zápis nesmie nič vytvoriť");
});

test("#115: --approve-as CLI odmietne aj s menom advokata", () => {
  const dir = spis();
  const r = runCli([
    "write", dir, "--file", navrh(dir, poucenie()), "--reason", "povysenie",
    "--apply", "--approve-as", "JUDr. Vojtěch Říha",
  ]);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /--approve-as sa už neprijíma/);
  assert.equal(pocet(dir), 0);
});

test("#115: --approve-as neprejde ani do L2", () => {
  const dir = spis();
  const r = runCli(["write", dir, "--file", navrh(dir, rozhodnutie()), "--reason", "nove", "--apply", "--approve-as", "x"]);
  assert.equal(r.code, 2, r.out);
  assert.equal(pocet(dir), 0);
});

test("schvalenie hostitela sa zapise do append-only historie zaznamu", () => {
  const dir = spis();
  runAsHost([
    "write", dir, "--file", navrh(dir, poucenie()), "--reason", "povysenie z veci Novak", "--apply",
  ], "JUDr. Vojtěch Říha");
  const subor = readdirSync(join(dir, MEMORY_DIR)).find((f) => f.startsWith("L-001"));
  assert.ok(subor);
  const ulozeny = parseRecord(readFileSync(join(dir, MEMORY_DIR, subor), "utf8"));
  const audit = ulozeny.timeline.at(-1);
  assert.ok(audit, "audit riadok chýba");
  assert.match(audit.text, /JUDr\. Vojtěch Říha/);
  assert.match(audit.text, /povysenie z veci Novak/);
  assert.equal(ulozeny.timeline.length, 2, "pôvodná história musí zostať");
});

// --- audit nesmie oslabiť bránu atomicity ---

test("audit riadok nenahradi stopu zmeny Pravdy", () => {
  const dir = spis();
  const p = poucenie();
  runAsHost(["write", dir, "--file", navrh(dir, p), "--reason", "zalozenie", "--apply"]);

  // Zmena Pravdy bez pridaného riadku histórie: audit riadok, ktorý zápis
  // pridáva sám, to nesmie zachrániť.
  const bezStopy = { ...p, truth: "Uplne inak." };
  const r = runAsHost(["write", dir, "--file", navrh(dir, bezStopy), "--reason", "obrat",
                    "--apply", "--if-revision", revision(dir, p.id)]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Historie|História/);
});

// --- validácia vstupu ---

test("chybajuci --file alebo --reason konci kodom 2 s napovedou", () => {
  const dir = spis();
  assert.equal(runCli(["write", dir, "--reason", "x"]).code, 2);
  assert.equal(runCli(["write", dir, "--file", navrh(dir, rozhodnutie())]).code, 2);
  assert.match(runCli(["write", dir, "--reason", "x"]).out, /--file/);
});

test("neexistujuci subor navrhu konci kodom 2, nie stack tracom", () => {
  const dir = spis();
  const r = runCli(["write", dir, "--file", join(dir, "niet.md"), "--reason", "x"]);
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.out, /node:internal|ENOENT: no such/);
});

// --- authorize: čas musí byť čas ---

test("schvalenie s nezmyselnym casom neprejde", () => {
  const diff = planWrite(undefined, poucenie(), "povysenie");
  assert.throws(() => authorize(diff, { by: "JUDr. Vojtěch Říha", at: "vcera" }), ApprovalRequiredError);
});

test("schvalenie s platnym ISO casom prejde", () => {
  const diff = planWrite(undefined, poucenie(), "povysenie");
  assert.doesNotThrow(() => authorize(diff, { by: "JUDr. Vojtěch Říha", at: "2026-09-01T10:00:00Z" }));
});

test("hlavicka diffu je gramaticky spravna pre kazdy druh zapisu", () => {
  const dir = spis();
  const r = rozhodnutie();

  assert.match(
    runCli(["write", dir, "--file", navrh(dir, r), "--reason", "x"]).out,
    /^Nový záznam D-001/m,
  );

  runCli(["write", dir, "--file", navrh(dir, r), "--reason", "x", "--apply"]);
  const zmeneny = {
    ...r,
    truth: "Napadame.",
    updated: "2026-09-02",
    timeline: [...r.timeline, { date: "2026-09-02", text: "obrat" }],
  };
  assert.match(
    runCli(["write", dir, "--file", navrh(dir, zmeneny), "--reason", "obrat", "--if-revision", revision(dir, r.id)]).out,
    /^Zmena záznamu D-001/m,
  );
});

function revision(dir: string, id: string): string {
  const token = new RegExp(`Revision ${id}: ([a-f0-9]{64})`).exec(runCli(["read", dir]).out)?.[1];
  assert.ok(token, `read must return revision for ${id}`);
  return token;
}

test("updating a record requires the exact revision from read", () => {
  const dir = spis();
  const original = rozhodnutie({ updated: new Date().toISOString().slice(0, 10), deadlines: ["2026-09-30"] });
  assert.equal(runCli(["write", dir, "--file", navrh(dir, original), "--reason", "create", "--apply"]).code, 0);
  const next = { ...original, deadlines: ["2026-10-31"], timeline: [...original.timeline, { date: original.updated, text: "termín opravený" }] };
  const file = navrh(dir, next);
  const noToken = runCli(["write", dir, "--file", file, "--reason", "update", "--apply"]);
  assert.equal(noToken.code, 1);
  assert.match(noToken.out, /--if-revision/);
  const token = revision(dir, original.id);
  assert.equal(runCli(["write", dir, "--file", file, "--reason", "update", "--if-revision", token, "--apply"]).code, 0);
  assert.notEqual(revision(dir, original.id), token);
  const stale = { ...next, deadlines: ["2099-12-31"], timeline: [...next.timeline, { date: original.updated, text: "ďalší návrh" }] };
  const result = runCli(["write", dir, "--file", navrh(dir, stale), "--reason", "stale", "--if-revision", token, "--apply"]);
  assert.equal(result.code, 1);
  assert.match(result.out, /revízi|revision/);
  assert.match(runCli(["read", dir]).out, /2026-10-31/);
  assert.doesNotMatch(runCli(["read", dir]).out, /2099-12-31/);
});

test("external same-day edit without history is still detected by proposal revision", () => {
  const dir = spis();
  const original = rozhodnutie();
  assert.equal(runCli(["write", dir, "--file", navrh(dir, original), "--reason", "create", "--apply"]).code, 0);
  const token = revision(dir, original.id);
  const name = readdirSync(join(dir, MEMORY_DIR)).find((name) => name.startsWith(original.id));
  assert.ok(name);
  writeFileSync(join(dir, MEMORY_DIR, name), serializeRecord({ ...original, deadlines: ["2026-11-30"] }));
  const next = { ...original, updated: "2026-09-02", timeline: [...original.timeline, { date: "2026-09-02", text: "poznámka" }] };
  const result = runCli(["write", dir, "--file", navrh(dir, next), "--reason", "update", "--if-revision", token, "--apply"]);
  assert.equal(result.code, 1);
  assert.match(runCli(["read", dir]).out, /2026-11-30/);
});
