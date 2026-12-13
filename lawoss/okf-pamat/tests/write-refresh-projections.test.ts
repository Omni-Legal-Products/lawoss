/**
 * Koord. #121: `write --apply` neobnovil index.md ani _STATUS.md.
 *
 * Audit 2026-10-25: po zápise záznamu `memory/index.md` neexistoval a ďalší
 * agent čítal index bez práve uloženého záznamu. Zápis teraz obnoví projekcie
 * v tom istom kroku, alebo nehlási úspech.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { serializeRecord } from "../src/record.ts";
import { newRecord, MEMORY_DIR } from "../src/index.ts";
import { statusSkeleton } from "../src/render.ts";

function spis(status?: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "okf-refresh-"));
  writeFileSync(join(dir, "spis.md"), "---\ntype: matter\njurisdiction: sk\n---\n# Vec\n");
  assert.equal(runCli(["init", dir]).code, 0);
  if (status !== null) writeFileSync(join(dir, "_STATUS.md"), status ?? statusSkeleton("sk"));
  return dir;
}

function navrh(dir: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "okf-refresh-navrh-")), "navrh.md");
  writeFileSync(path, serializeRecord(newRecord({
    id: "U-001", type: "task", jurisdiction: "sk", title: "Podať odvolanie", description: "lehota 15 dní",
    created: "2026-10-25", updated: "2026-10-25", truth: "Podať odvolanie proti rozsudku.",
    timeline: [{ date: "2026-10-25", text: "rozsudok doručený" }], deadlines: ["2026-11-09"],
  })));
  return path;
}

test("#121 write --apply obnoví index.md, log.md aj _STATUS.md v tom istom kroku", () => {
  const dir = spis();
  const r = runCli(["write", dir, "--file", navrh(dir), "--reason", "z rozsudku", "--apply"]);
  assert.equal(r.code, 0, r.out);
  const index = join(dir, MEMORY_DIR, "index.md");
  assert.ok(existsSync(index), "index.md musí existovať hneď po zápise");
  assert.match(readFileSync(index, "utf8"), /U-001/);
  assert.match(readFileSync(join(dir, MEMORY_DIR, "log.md"), "utf8"), /rozsudok doručený/);
  const status = readFileSync(join(dir, "_STATUS.md"), "utf8");
  assert.match(status, /2026-11-09/);
  assert.match(status, /U-001/);
  // Samostatný sync už nemá čo meniť.
  assert.match(runCli(["sync", dir]).out, /bez zmeny/);
});

test("#121 konflikt v _STATUS.md sa nezamlčí a index sa obnoví aj tak", () => {
  // Nadpis „Lehoty" bez markerov: render by pridal druhú sekciu, preto zlyhá.
  const dir = spis("# Status\n\n## Lehoty\n\nručná tabuľka\n");
  const r = runCli(["write", dir, "--file", navrh(dir), "--reason", "z rozsudku", "--apply"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Zapísané: U-001/);
  assert.match(r.out, /UPOZORNENIE: .*neobnovili/);
  assert.match(r.out, /sync --apply/);
  assert.match(readFileSync(join(dir, MEMORY_DIR, "index.md"), "utf8"), /U-001/);
});

test("#121 spis bez _STATUS.md: index sa obnoví, status sa zápisom nezakladá", () => {
  const dir = spis(null);
  const r = runCli(["write", dir, "--file", navrh(dir), "--reason", "z rozsudku", "--apply"]);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /UPOZORNENIE/);
  assert.match(readFileSync(join(dir, MEMORY_DIR, "index.md"), "utf8"), /U-001/);
  assert.equal(existsSync(join(dir, "_STATUS.md")), false);
});
