/**
 * Koord. #127: najbližší priečinok s menom `Office` sa stal kanceláriou.
 *
 * Audit 2026-10-25: hľadanie bralo prvý `Office` alebo `_kancelaria` do
 * ôsmich úrovní bez kontroly, že patrí vaultu. Advokátov vlastný
 * `Documents/Office` tak mohol dostať zápisy L1/L3. Kancelária musí mať
 * značku (`okf.config` alebo `memory/`) a hľadanie končí na koreni vaultu.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findOfficeDir } from "../src/store.ts";

function strom(): { root: string; matter: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "okf-office-marker-")));
  const matter = join(root, "Documents", "AK", "N", "Novak", "Spisy", "M-001");
  mkdirSync(join(matter, "memory"), { recursive: true });
  writeFileSync(join(matter, "spis.md"), "---\ntype: matter\njurisdiction: sk\n---\n");
  return { root, matter };
}

test("#127 holý priečinok Office bez značky nie je kanceláriou", () => {
  const { root, matter } = strom();
  mkdirSync(join(root, "Documents", "Office"), { recursive: true });
  writeFileSync(join(root, "Documents", "Office", "faktura.docx"), "x");
  assert.equal(findOfficeDir(matter), undefined);
});

test("#127 Office so značkou nad koreňom vaultu sa nepoužije", () => {
  const { root, matter } = strom();
  mkdirSync(join(root, "Documents", "AK", ".obsidian"), { recursive: true });
  mkdirSync(join(root, "Documents", "Office"), { recursive: true });
  writeFileSync(join(root, "Documents", "Office", "okf.config"), "# cudzia\n");
  assert.equal(findOfficeDir(matter), undefined);
});

test("#127 hľadanie nejde nad domovský priečinok", { skip: process.platform === "win32" }, () => {
  const { root, matter } = strom();
  mkdirSync(join(root, "Office", "memory"), { recursive: true });
  const home = process.env.HOME;
  process.env.HOME = join(root, "Documents");
  try {
    assert.equal(findOfficeDir(matter), undefined);
  } finally {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  }
});

test("#127 kancelária vaultu so značkou sa nájde", () => {
  const { root, matter } = strom();
  mkdirSync(join(root, "Documents", "AK", ".obsidian"), { recursive: true });
  mkdirSync(join(root, "Documents", "AK", "Office"), { recursive: true });
  writeFileSync(join(root, "Documents", "AK", "Office", "okf.config"), "# kancelária\n");
  assert.equal(findOfficeDir(matter), join(root, "Documents", "AK", "Office"));
  mkdirSync(join(root, "Documents", "AK", "_kancelaria", "memory"), { recursive: true });
  assert.equal(findOfficeDir(join(root, "Documents", "AK", "_kancelaria")), join(root, "Documents", "AK", "_kancelaria"));
});
