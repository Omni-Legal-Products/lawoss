# Ověření právního základu CZ/SK lhůt (WP 1.2)

- **Datum ověření:** 27. 12. 2026
- **Ověřil:** agent VŘ (Perplexity Computer), technické ověření zdrojů. **Nejde o právní schválení sady pravidel.**
- **Předmět:** `apps/server/src/lawoss/deadlines/rule-packs/{cz,sk,holidays-2026}.json` (verze `2026-proposed`, stav `synthetic_only`)
  a jejich port `lawoss/rust/crates/lawoss-deadlines-czsk`.

## Česká republika

| Ustanovení | Zdroj a znění | Výsledek |
|---|---|---|
| § 204 odst. 1 o. s. ř. | e-Sbírka, zákon č. 99/1963 Sb., znění od 1. 9. 2026 do 31. 10. 2026 ([odkaz](https://e-sbirka.gov.cz/sb/1963/99/2026-09-01#par_204)) | Odvolání do 15 dnů od doručení písemného vyhotovení. Odpovídá `duration.count = 15`. |
| § 57 odst. 1 a 2 o. s. ř. | tamtéž ([odkaz](https://e-sbirka.gov.cz/sb/1963/99/2026-09-01#par_57)) | Den události se nezapočítává; konec na sobotu, neděli nebo svátek se posouvá na nejbližší pracovní den. Odpovídá `excludeTriggerDay = true`, `finalDayAdjustment = next_eligible_day`. |
| § 57, § 204 ve znění od 1. 11. 2026 | e-Sbírka, `diff` znění 2026-09-01 → 2026-11-01 (novela 197/2026 Sb.) | Beze změny (0 změněných fragmentů). |
| §§ 1–3 zákona č. 245/2000 Sb. | e-Sbírka, znění od 13. 5. 2026 ([odkaz](https://e-sbirka.gov.cz/sb/2000/245/2026-05-13)) | Svátky 2026 (Velký pátek 3. 4., Velikonoční pondělí 6. 4.) odpovídají 13 datům v `cz-holidays-2026-proposed`. |

**Zjištění CZ-1:** profil `cz-civil-appeal` deklaruje účinnost do 31. 12. 2026, ale jako zdroj cituje znění o. s. ř. účinné jen do 31. 10. 2026.
Obsah § 57 a § 204 se od 1. 11. 2026 nezměnil, výpočet je tedy věcně správný. Při právním schválení je ale potřeba doplnit zdroj
`/sb/1963/99/2026-11-01`. Kód jsem neměnil: sada pravidel je chráněná kontrolním součtem a mění ji jen odpovědný advokát.

## Slovenská republika (Slov-Lex, mimo e-Sbírku)

| Ustanovení | Zdroj a znění | Výsledek |
|---|---|---|
| § 362 odst. 1 CSP | Slov-Lex, zákon č. 160/2015 Z. z., znění od 15. 7. 2026 ([odkaz](https://static.slov-lex.sk/static/SK/ZZ/2015/160/20260715.portal)) | Odvolání v lhůtě 15 dní od doručení rozhodnutí. Odpovídá. |
| § 121 odst. 2 a 4 CSP | tamtéž | Den události se nezapočítává; konec na sobotu nebo den pracovního klidu se posouvá na nejbližší pracovní den. Odpovídá. |
| §§ 1, 2, 4b zákona č. 241/1993 Z. z. | Slov-Lex, znění od 1. 11. 2025 do 28. 10. 2026 ([odkaz](https://static.slov-lex.sk/static/SK/ZZ/1993/241/20251101.portal)) a od 29. 10. 2026 ([odkaz](https://static.slov-lex.sk/static/SK/ZZ/1993/241/20261029.portal), novela 256/2026 Z. z.) | Dny pracovního klidu 2026 odpovídají 11 datům v `sk-holidays-2026-proposed` (§ 2 odst. 3: 1. 9., 28. 10. a 17. 11. nejsou dny pracovního klidu; § 4b: 15. 9. a 8. 5. v roce 2026 nejsou). Novela 256/2026 Z. z. doplnila jen pamětní den 18. 9., dny pracovního klidu nemění. |

**Zjištění SK-1:** profil `sk-civil-appeal` cituje znění zákona č. 241/1993 Z. z. účinné do 28. 10. 2026. Od 29. 10. 2026 platí nové znění,
dny pracovního klidu jsou ale stejné. Při schválení je třeba doplnit zdroj `20261029`.

## Stav právní pojistky

Obě sady pravidel zůstávají `synthetic_only` bez přezkoumávajícího advokáta. `select_rule` v Rustu (stejně jako `selectRule` v TS) proto vrací
`unverified_rule` a potvrzení lhůty zůstává nedostupné. Toto ověření je podklad pro odpovědného advokáta, nikoli schválení.
Pokrytí svátků je jen rok 2026; výpočty, které zasahují do roku 2027, se odmítají (`rule_outside_coverage`).
