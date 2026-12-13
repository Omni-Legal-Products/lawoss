# Označovanie obsahu vytvoreného AI (AI Act, čl. 50 ods. 2)

Stav: platí od verzie, ktorá obsahuje túto zmenu. Rozhodnutie MČ 2. 12. 2026: minimálne a nerušivé splnenie povinnosti, advokát v dokumente nič nové nevidí.

## Prečo

LAWOSS integruje model AI, ktorý si pripojí používateľ, a generuje text. Projekt preto posudzujeme ako poskytovateľa systému AI podľa čl. 3 bodu 3 nariadenia (EÚ) 2024/1689. Výnimka pre open source v čl. 2 ods. 12 sa na čl. 50 nevzťahuje. Čl. 50 ods. 2 vyžaduje, aby výstupy boli „označené v strojovo čitateľnom formáte a zistiteľné ako umelo vygenerované alebo zmanipulované“, pokiaľ je to technicky možné. Povinnosť sa uplatňuje od 2. 8. 2026; prechodná lehota do 2. 12. 2026 (čl. 111 ods. 4) platí len pre systémy uvedené na trh pred 2. 8. 2026.

Právne posúdenie a jeho riziká sú v koordinačnom repozitári (spec `ai-oznacovanie-obsahu`).

## Čo LAWOSS označuje

Nový súbor, ktorý agent vytvorí úkonom `create_file` nástroja `lawoss_files`:

| Formát | Označenie | Viditeľné pre čitateľa |
|---|---|---|
| `.docx` | vlastné vlastnosti dokumentu v `docProps/custom.xml`: `AIGenerated` = `true`, `AIGenerator` = `LAWOSS`, `DigitalSourceType` = `http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia`, `AILegalBasis` | nie, len v Súbor > Vlastnosti > Vlastné |
| `.md` | posledný riadok `<!-- lawoss:ai-generated generator="LAWOSS" digital-source-type="…" basis="…" -->` | nie, komentár HTML sa pri zobrazení nevykreslí |
| `.txt` | bez označenia | nie |

Hodnota `DigitalSourceType` pochádza zo slovníka IPTC, ktorý používajú aj nástroje C2PA, takže označenie je interoperabilné. Označenie je deterministické (bez času a modelu), aby schválenie na karte, viazané na SHA-256 bajtov, platilo aj pri vykonaní.

Kód: `apps/server/src/lawoss/ai-content-marking.ts`, `docx-writer.ts`, `file-create.ts`.

## Technické limity

- Čistý text (`.txt`) nemá miesto na metadáta bez zmeny viditeľného obsahu. Tu sa uplatňuje „pokiaľ je to technicky možné“.
- Metadáta nie sú odolné: kopírovanie textu do iného dokumentu alebo uloženie ako nový súbor ich môže odstrániť. Robustný vodoznak textu nie je pri modeloch tretích strán cez API v LAWOSS dostupný.
- Neoznačuje sa: odpoveď v chate (advokát vie, že pracuje s AI), úpravy existujúcich dokumentov a šablón cez Word a editor (pomocná redakčná funkcia alebo obsah advokáta), súhrny a registre `lawoss_documents` (majú vlastnú overenú identitu výstupu). Rozšírenie na ďalšie cesty je samostatná úloha.

## Povinnosti advokáta (nasadzujúci subjekt)

LAWOSS nepridáva viditeľnú pätičku ani upozornenie. Čl. 50 ods. 4 (deep fake, text uverejnený na informovanie verejnosti o veciach verejného záujmu) sa na bežné podania a zmluvy nevzťahuje. Ak advokát takýto text zverejňuje, zverejnenie je jeho povinnosťou.
