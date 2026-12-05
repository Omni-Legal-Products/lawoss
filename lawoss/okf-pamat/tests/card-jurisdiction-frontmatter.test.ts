/**
 * Koord. #122: jurisdikcia sa brala z ktoréhokoľvek riadku karty veci.
 *
 * Audit 2026-10-25: `spis.md` bez jurisdikcie vo frontmatteri, ale s riadkom
 * `jurisdiction: sk` v tele, sa hlásil ako slovenský. Kľúč platí iba medzi
 * oddeľovačmi frontmatteru.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jurisdictionFromCard } from "../src/store.ts";

function karta(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "okf-karta-"));
  writeFileSync(join(dir, "spis.md"), text);
  return dir;
}

test("#122 riadok jurisdiction v tele karty nie je jurisdikciou veci", () => {
  const dir = karta("---\ntype: matter\ntitle: Vec\n---\n# Vec\n\nZ e-mailu klienta:\njurisdiction: sk\n");
  assert.equal(jurisdictionFromCard(dir), undefined);
});

test("#122 karta bez frontmatteru jurisdikciu nemá", () => {
  assert.equal(jurisdictionFromCard(karta("jurisdiction: sk\n# Vec\n")), undefined);
});

test("#122 jurisdikcia vo frontmatteri platí, aj keď telo hovorí inak", () => {
  const dir = karta("---\ntype: matter\njurisdiction: cz\n---\n# Vec\n\njurisdiction: sk\n");
  assert.equal(jurisdictionFromCard(dir), "cz");
  assert.equal(jurisdictionFromCard(karta('---\r\njurisdiction: "sk"\r\n---\r\n')), "sk");
});
