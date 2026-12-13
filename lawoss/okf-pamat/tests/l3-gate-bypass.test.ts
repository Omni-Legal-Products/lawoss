/**
 * Koord. #116: brána L3 prepúšťala skutočné identifikátory.
 *
 * Reprodukuje pokus z auditu 2026-10-25 nad subjektom „Ján Novák" s rodným
 * číslom 750101/1234: neviditeľná medzera, „J. Novák", prameň s menom UBO
 * a konateľa. Každý z nich musí skončiť chybou `L3_LEAK`, nie tichým prechodom.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateStore } from "../src/validate.ts";
import type { OkfRecord } from "../src/record.ts";

function base(over: Partial<OkfRecord>): OkfRecord {
  return {
    okf: 1, id: "X-001", type: "decision", title: "t", description: "s", layer: "L2", jurisdiction: "sk",
    status: "active", created: "2026-10-25", updated: "2026-10-25", truth: "", timeline: [],
    source: "test", verified_via: "test", verified_at: "2026-10-25", ...over,
  } as OkfRecord;
}

const OSOBA = base({
  id: "S-001", type: "subject", title: "Ján Novák", birth_number: "750101/1234", birth_place: "Banská Bystrica",
  pep: "starosta obce Hrnčiarovce",
} as Partial<OkfRecord>);

const FIRMA = base({
  id: "S-002", type: "subject", title: "Gh Real Estate s.r.o.", registry_id: "29139643",
  ubo: ["Mária Tajná"], representatives: ["Peter Konateľ (konateľ)"],
} as Partial<OkfRecord>);

function pramen(truth: string): OkfRecord {
  return base({ id: "A-001", type: "authority", layer: "L3", truth });
}

function leak(truth: string): boolean {
  return validateStore([OSOBA, FIRMA, pramen(truth)]).some((f) => f.code === "L3_LEAK" && f.severity === "error");
}

test("#116 kontrola: obyčajná citácia mena a rodného čísla je blokovaná", () => {
  assert.ok(leak("Vo veci Ján Novák, r. č. 750101/1234, súd rozhodol."));
});

test("#116 neviditeľná medzera v mene ani v rodnom čísle bránu neobíde", () => {
  assert.ok(leak("Vo veci Já​n No‌vák súd rozhodol."), "zero-width v mene");
  assert.ok(leak("r. č. 7501​01/12­34"), "zero-width a soft hyphen v rodnom čísle");
  assert.ok(leak("Vo veci Ján⁠ Novák súd rozhodol."), "word joiner");
});

test("#116 latinke podobné písmená a široké tvary bránu neobídu", () => {
  assert.ok(leak("Vo veci Ján Nоvák súd rozhodol."), "cyrilské o");
  assert.ok(leak("IČO ２９１３９６４３"), "široké číslice IČO");
});

test("#116 skrátené meno „J. Novák\" je blokované", () => {
  assert.ok(leak("Žalobca J. Novák namietal premlčanie."));
  assert.ok(leak("Žalobca J Novák namietal premlčanie."));
});

test("#116 prameň, ktorý menuje iba UBO alebo konateľa, je blokovaný", () => {
  assert.ok(leak("Konečným užívateľom výhod bola Mária Tajná."), "UBO");
  assert.ok(leak("Za spoločnosť konal Peter Konateľ."), "konateľ");
  assert.ok(leak("Za spoločnosť konal P. Konateľ."), "skrátený konateľ");
});

test("#116 priezvisko spolu s miestom narodenia alebo PEP funkciou je blokované", () => {
  assert.ok(leak("Novák, narodený v Banská Bystrica, namietal."), "priezvisko + miesto narodenia");
  assert.ok(leak("Novák ako starosta obce Hrnčiarovce podpísal zmluvu."), "priezvisko + PEP funkcia");
});

test("#116 samotné priezvisko ostáva varovaním, čistý prameň prechádza", () => {
  const f = validateStore([OSOBA, FIRMA, pramen("Podľa komentára Novák k § 100 OZ je lehota prekluzívna.")]);
  assert.ok(!f.some((x) => x.code === "L3_LEAK"), JSON.stringify(f));
  assert.ok(f.some((x) => x.code === "L3_LEAK_SUSPECT"));
  const cisty = validateStore([OSOBA, FIRMA, pramen("Premlčacia doba začína plynúť odo dňa, keď sa právo mohlo vykonať.")]);
  assert.ok(!cisty.some((x) => x.code.startsWith("L3_LEAK")), JSON.stringify(cisty));
});
