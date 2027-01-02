# OKF pamäťové jadro (`@lawoss/okf-pamat`)

Pamäť spisu, ktorú vie čítať aj zapisovať agent, a ktorú zároveň otvorí
a upraví advokát. Žiadna databáza ani embeddingy —
markdown v spise, presne tam, kde spis leží.

Implementuje pamäťovú časť [spec 0002 — OKF](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/blob/main/specs/0002-okf-operacny-system-praxe.md).
Štruktúru spisu (profily A/B/C, karty, retrofit) **nezakladá ani nemení** —
to zostáva skillu `novy-spis`. Toto jadro vlastní iba pamäť.

## Existujúca pamäť a karta bez migrácie

Alias koreňa či jeho predka sa rozlíši na skutočnú cestu. Vnútorné odkazy pamäťových zdrojov smú zostať iba v príslušnom koreni; externé granty sú oddelené autority. Zápis používa overené fyzické cesty, CAS a existujúci journal/lock protokol ([#111](https://github.com/Omni-Legal-Products/lawoss/issues/111)).

Opt-in `.lawoss/memory-profile.json` mapuje existujúcu Markdown pamäť, kartu,
pracovnú poznámku a denník aj v oddelených koreňoch. `read` dá profilu prednosť;
neplatný profil je neúplné čítanie. `workspace-read` načíta celé texty s cestami,
rolami a SHA-256. `workspace-save --file request.json` pripraví náhľad celej sady;
až `--apply` uloží zmeny s kontrolou revízií a snapshotmi.

[Špecifikácia a hranice](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/blob/06aba22/specs/2026-09-21-riha-memory-parity.md),
[presný profil, schéma SAVE, shell príkazy a obnova](SKILL.md#existujúca-súborová-pamäť-profil-má-prednosť).
Nevzniká `memory/`, `_STATUS.md` ani druhá karta. Typované mutácie aj `validate`,
`preamble`, `aml` sa odmietnu. Dokumentácia typovaných vrstiev nižšie platí bez profilu.

```sh
node bin/okf-memory.ts workspace-read /absolute/workspace --matter synthetic-01 --allow-root /absolute/vault --json
node bin/okf-memory.ts workspace-save /absolute/workspace --allow-root /absolute/vault --file /absolute/private-work/request.json --json
node bin/okf-memory.ts workspace-save /absolute/workspace --allow-root /absolute/vault --file /absolute/private-work/request.json --apply --json
```

`--allow-root` opakuj pre všetky schválené externé korene. Zápis pokrýva všetky
`writable` zdroje; povolené sú iba `case_memory`, `case_card`, `work_note`, `task_log`.
Ostatné roly sú read-only. Frontmatter ostáva doslovný, denník append-only,
pôvodné dátumy sa načítaním neposúvajú. Konflikt potrebuje nový LOAD a zosúladenie.
Snapshoty a journal sú v `.lawoss/memory-history/`; nedokončená obnova blokuje
ďalšie úplné čítanie/zápis a potrebuje ručné riešenie podľa skillu.

[Natívny handoff](../okf-handoff/README.md) používa rovnaký reader. Externé korene
mu povoľuje host prostredím `LAWOSS_MEMORY_ALLOWED_ROOTS='["/absolute/vault"]'`;
profil ani shell agenta už bežiacej appky si grant neudelia. Nevzniká GUI výber
koreňov ani záznam externej pamäte v existujúcom prehľade aplikácie. Session pripne
sémantickú väzbu, obsahové revízie ostávajú prípustné. Chyba zachová posledný dobrý
checkpoint a označí ho za neaktuálny. Adaptér nespracúva ISIR/JSON/PDF ani sa
sám neučí pravidlá. Čas LOAD nepotvrdzuje právne overenie.

## Tri vrstvy

| Vrstva | Typy záznamov | Kto smie zapísať |
|---|---|---|
| **L1** kancelária | `rule` (pravidlo), `lesson` (poučenie) | iba človek |
| **L2** spis | `matter`, `decision`, `subject`, `question`, `screening`, `claim`, `evidence`, `task` | agent sám |
| **L3** právo | `authority` (prameň) | iba človek |

`lesson` je samostatný typ, nie podtyp poznámky: to, čo sa model naučil zle,
je iná kategória než obsah spisu a maže sa inak.

## Dôkazná vrstva — `claim` a `evidence`

`claim` (tvrdenie) nesie, **kto čo tvrdí a či je to preukázané**; `evidence` (dôkaz)
nesie listinu alebo iný dôkazný prostriedok a to, čo má preukazovať. Väzba je
**obojsmerná** a validátor ju stráži: jednosmerne vedená väzba sa po pár mesiacoch
rozíde a matica potom ukáže dôkaz, ktorý k tvrdeniu nevedie.

```
C-001  tvrzení   „Pohledávka P42 je zjištěná"   supporting_evidence: ["E-001"]
E-001  důkaz     Protokol B-148                 proves: ["C-001"]
```

Druh dôkazu je kanonická hodnota, **právne ukotvenie je jurisdikčné**:

| `evidence_kind` | 🇨🇿 ustanovenie |
|---|---|
| `document` | § 129 zák. č. 99/1963 Sb. |
| `witness` | § 126 |
| `expert_opinion` | § 127 (§ 127a pri posudku predloženom účastníkom) |
| `inspection` | § 130 |
| `party_examination` | § 131 |

> [!WARNING]
> **Dve rozšírené nepresnosti, overené 2. 9. 2026 v plnom znení.** § 125 **nie je**
> listina — je to demonštratívny výpočet dôkazných prostriedkov („zejména… a jiné
> listiny"). Listinu upravuje **§ 129**, ohliadku **§ 130** (nie § 129).
>
> Slovenské ukotvenie zámerne chýba: Civilný sporový poriadok nebol overený
> a domýšľať ho by bolo tiché prekladanie právnych pojmov.

### Matica tvrdenie × dôkaz

Blok `evidence_matrix` premietne dôkaznú vrstvu do `_STATUS.md`. Je **marker-only** —
renderuje sa iba tam, kde si ho advokát vyžiadal.

```
| Tvrzení | E-001 | E-002 | E-003 | Stav |
|---|---|---|---|---|
| C-001 | ✓✓ | – | – | prokázáno |
| C-002 | – | ✓✓ | ~ | prokázáno |

_✓✓ přímý a spolehlivý · ✓ podpůrný · ~ nepřímý · ✗ vyvrací · – nesouvisí_

**Důkazní břemeno**

| Tvrzení | Břemeno nese | Stav | Věrohodnost |
|---|---|---|---|
| C-001 | S-002 | prokázáno | vysoká |
```

Značka v bunke je **zobrazenie dvoch zapísaných hodnôt** (`evidence_strength`
a `reliability`), nie právny záver.

> [!IMPORTANT]
> **`proof_status` nástroj neodvodzuje.** Je to hodnota, ktorú zapisuje advokát;
> tvrdenie s tromi podpornými dôkazmi môže byť „neprokázáno" a matica to takto
> ukáže. „Tri dôkazy = preukázané" je právna domnienka, nie výpočet — a test to
> stráži, aby to niekto v budúcnosti neoptimalizoval.

## AML evidencia

`subject` nesie identifikačné údaje podľa **§ 5 ods. 1 zák. č. 253/2008 Sb.** (CZ) a **§ 7 ods. 1 zák. č. 297/2008 Z. z.** (SK) — rodné číslo,
miesto narodenia, pohlavie, občianstvo, trvalý pobyt, doklad totožnosti; pri právnickej
osobe právnu formu, sídlo, zápis v registri, konajúce osoby a skutočného majiteľa.

`screening` (CZ `provereni`, SK `preverenie`) je **úkon v čase, nie vlastnosť osoby**:
dátum, režim `light`/`medium`/`hard`, prehľadané registre, výsledok PEP a sankcií,
pôvod prostriedkov, riziková kategória, záver a platnosť. Každé preverenie je vlastný
záznam — archivovateľný 10 rokov podľa § 16 a opakovateľný podľa § 9.

### Kde to leží

Identifikácia sa robí raz pri vzniku obchodného vzťahu, nie pri každej kauze. Preto
`subject` a `screening` žijú v **zložke klienta** a spis na ne odkazuje `[[S-001]]`.
`readScope()` prečíta vec, klienta aj kanceláriu. Zložku klienta hľadá podľa
`client.md` (aj legacy `klient.md`) medzi predkami veci, bez pôvodného obmedzenia
na štyri úrovne; bez karty použije `client_path` v konfigurácii kancelárie.

### Citlivé údaje

Rodné číslo, číslo dokladu, trvalý pobyt a dátum narodenia sú v tabuľke označené
`sensitive`. To má dva dôsledky, oba automatické:

1. **Maskujú sa** vo výstupoch pre človeka — `750101/••••`, `12•••••••`. Nikdy sa
   nemaskuje uložený súbor; záznam je dôkazný materiál a musí zostať úplný.
2. **Sú jehlami detektora úniku.** Nové citlivé pole je tým pádom strážené hneď,
   ako sa pridá do tabuľky — nedá sa pridať údaj a zabudnúť rozšíriť bránu.

> [!WARNING]
> Maskovanie nie je bezpečnostné opatrenie. Kto má prístup k adresáru spisu, má
> prístup k plným údajom. Šifrovanie úložiska je samostatná vec, ktorú toto nerieši.

### Kontroly

| Kód | Kedy | Nález |
|---|---|---|
| `SENSITIVE_IN_SUMMARY` | rodné číslo alebo iný citlivý údaj v `popis`, ktorý ide do `index.md` a projekcie | **chyba** |
| `UNKNOWN_VALUE` | hodnota mimo výpočet (`role`, `person_type`, `mode`, `state`, druh udalosti…) — kontroly viazané na pole sa nevykonajú | varovanie |
| `DEADLINE_PASSED` | lehota v `deadlines` je v minulosti a záznam je stále `active` | varovanie |
| `L3_LEAK_NAME` | zhoda celého mena v L3 znížená na varovanie politikou kancelárie (`leak_name_severity: warning` + povinný `leak_name_reason`); identifikátory sa takto zmäkčiť nedajú | varovanie |
| `STANDING_AUTH_INVALID` | poverenie v `okf.config` sa nedá prečítať alebo je neúplné; od koord. #115 sa trvalé poverenie aj tak nepoužíva | varovanie |
| `STANDING_AUTH_DISABLED` | `okf.config` obsahuje trvalé poverenie, ktoré sa od koord. #115 nepoužíva a zápisy do L1/L3 nekryje | varovanie |
| `CITATION_UNRESOLVED` | `[^id]` v texte bez položky v `sources` — veta vyzerá podložene a nie je | **chyba** |
| `SOURCE_ID_DUPLICATE` | to isté `id` prameňa dvakrát | **chyba** |
| `L3_SOURCE_MISSING` | `authority` bez `source`/`verified_via`/`verified_at` — do L3 sa nezapíše ani nevaliduje bez overeného prameňa | **chyba** |
| `SUBJECT_SOURCE_MISSING` | `subject` bez `source` (zdroja overenia — OR/ARES/register) | varovanie |
| `AML_MISSING` | subjekt v role `klient` nemá žiadne preverenie | varovanie |
| `AML_EXPIRED` | `platnost_do` preverenia je v minulosti (§ 9) | varovanie |
| `AML_INCOMPLETE` | FO, PO alebo podnikateľ nemá kompletnú sadu podľa predpisu svojej jurisdikcie | varovanie |
| `AML_RULESET_UNVERIFIED` | jurisdikcia nemá overenú povinnú sadu | varovanie |
| `PARSE` | súbor sa nedá prečítať — vypíše sa a preskočí, zvyšok spisu sa načíta | **chyba** |

### Dve jurisdikcie, dve sady — a naozaj sa líšia

Overené proti doslovnému zneniu 31. 8. 2026: CZ z [§ 5 zák. č. 253/2008 Sb.](https://krajta.slv.cz/2008/253/par_5),
SK z [§ 7 zák. č. 297/2008 Z. z.](https://www.slov-lex.sk/ezbierky/pravne-predpisy/SK/ZZ/2008/297/) (znenie k 17. 8. 2026).

| Údaj o fyzickej osobe | 🇨🇿 § 5 | 🇸🇰 § 7 |
|---|---|---|
| miesto narodenia | **áno** | nie |
| pohlavie | len ak **nebolo pridelené rodné číslo** | nie |
| orgán, ktorý doklad vydal, a platnosť dokladu | **áno** | nie |
| označenie registra a číslo zápisu u právnickej osoby | nie | **áno** |
| adresa skutočného miesta výkonu činnosti | nie | **áno, ak je odlišná** |

Preto dve sady, nie jedna preložená. Ten istý záznam prejde slovenskou kontrolou
a v českej mu chýbajú tri polia — a naopak. Rodné číslo má v oboch predpisoch
náhradu, ale rôznu: CZ „datum narození **a pohlaví**", SK len dátum narodenia.

> [!NOTE]
> `AML_REQUIRED` v `src/schema.ts` vynucuje **zákonné minimum**, nie kancelárske zvyklosti.
> Identifikačný formulár kancelárie môže žiadať viac (napr. rodné priezvisko) — také polia
> zostávajú voliteľné. Jurisdikcia bez overenej sady sa nekontroluje českými pravidlami;
> validátor to ohlási ako `AML_RULESET_UNVERIFIED`.

Jadro **preverenie nevykonáva** — nesie jeho výsledok a stráži lehotu. Volanie registrov,
PEP a sankcií patrí skillom a MCP konektorom; miešať to sem by z pamäte spravilo sieťový nástroj.

## Tvar záznamu

Jeden kanonický tvar pre obe jurisdikcie — **jadro stojí na anglických kľúčoch**.

```markdown
---
okf: 1
id: D-001
type: decision
title: Nenapadat mistni prislusnost
description: Zdrzeni prevazuje nad vyhodou zmeny soudu
layer: L2
jurisdiction: cz
status: active
created: 2026-09-01
updated: 2026-09-01
deadlines: ["2026-09-12"]
---

## Truth

Miestnu príslušnosť nenapádame.

## History

- 2026-09-01 — rozhodnuté po porade s klientom
```

**Truth** je aktuálny zapísaný obsah; názov sekcie sám nepotvrdzuje jeho správnosť.
**History** sa cez zápisové API iba rozširuje. Prístup k súborom cez iný editor
nie je nezmeniteľný auditný archív.

Štruktúru riadi agent: smie použiť **vlastný typ** (vždy L2, varovanie `AGENT_TYPE`),
**vlastné sekcie** `## …` (zachovajú sa doslovne a v poradí) a zoznam **zapojených
subjektov** `participants` (súd, úrad, kontakt; mená sú jehlami brány úniku do L3).
Známe sú aj nesporné typy `requirement`, `instrument` a `relation`. Deterministické
ostávajú kritické údaje: `deadlines` a `due` iba ako ISO dátum (`DATE_INVALID`)
a tvar spisovej značky `matter_ref` (`CASE_NUMBER_FORMAT`). Podrobne v `SKILL.md`.

### Prečo anglicky

Perzistencia je anglická, **rozhranie lokalizované**. Dôsledky:

- **Nová krajina je nový locale, nie tretia kolónka schémy a migrácia dát.** Pri lokalizovanej perzistencii by Poľsko znamenalo tretiu sadu kľúčov, tretie nadpisy, tretí názov priečinka a testovú maticu 3×.
- **Spis prenesený medzi jurisdikciami sa neprepisuje.** Česká pobočka otvorí slovenský spis a číta ho; český a slovenský záznam môžu ležať v jednom priečinku.
- **Jurisdikcia je hodnota poľa, nie názov adresára** — jeden `memory/` namiesto `pamet/` × `pamat/`.

Stĺpce `cz` a `sk` v `src/schema.ts` **zostávajú**, ale prestali byť kľúčmi — sú z nich
popisky pre človeka. Používa ich validátor v hláškach („chýba: místo narození") a appka
pri zobrazení. Renderované tabuľky v `_STATUS.md` aj hlášky CLI zostávajú v jazyku
používateľa; markery sú kanonické.

> [!NOTE]
> Kde sa právo medzi jurisdikciami naozaj líši, riešením **nie je jeden kľúč s dvomi
> prekladmi, ale dve kanonické polia s odlišným významom.** Preklad rieši jazyk,
> nie rozdiel v práve — preto sú AML povinné sady CZ a SK dve, nie jedna preložená.

## Štyri brány, ktoré nie sú v prompte

1. **Stopa vecnej zmeny** — zmena `## Truth` alebo vecných metadát (napríklad
   `deadlines`, stav, zdroje, overenia) musí v tom istom zápise pridať riadok
   do `## History` a aktualizovať `updated`. Diff zahŕňa aj zmenené metadáta.
2. **Append-only história** — stará história musí byť doslovnou predponou novej.
   Zápisové API odmietne jej prepísanie alebo skrátenie.
3. **Human gate** — L1, L3 a mazanie vyžadujú schválenie advokáta. CLI ho
   neprijme z argumentu (`--approve-as`) ani z trvalého poverenia v `okf.config`,
   zápis len navrhne (koord. #115). Schválenie odovzdáva iba hostiteľ v procese
   a zápis zaznamená meno a čas schválenia do histórie. Ide o procesnú
   evidenciu, nie autentifikáciu človeka ani kryptografický podpis. Priamy
   editor môže zmeniť súbor mimo brán; agent preto zapisuje cez `okf-memory write`.
4. **Zákaz úniku L2 → L3** — právny prameň nesmie obsahovať identifikátor
   klienta zo subjektov spisu. Hľadá sa aj v histórii záznamu, bez ohľadu na
   diakritiku a veľkosť písmen, a **podľa sily zhody** — falošný poplach
   a únik nemajú rovnakú cenu:

   | Sila | Čo to je | Nález |
   |---|---|---|
   | `hard` | IČO (aj písané „291 396 43"), dátum narodenia (ISO aj `11. 4. 1975`) | **chyba** — blokuje |
   | `strong` | celé meno alebo obchodná firma, aj bez právnej formy | **chyba** — blokuje |
   | `weak` | samotné krátke priezvisko, celé meno v inom páde („Jána Nováka") | varovanie na revíziu, neblokuje |

   Meno osoby sa hľadá v oboch poradiach („Novák Ján" aj „Ján Novák").
   Zhoda musí sedieť na hranicu slova — „Rada" nechytí „porada". Meno kratšie
   než 4 znaky sa nehľadá vôbec, takže „Lex s.r.o." nespustí poplach nad
   slovom „lexikón". Prahy sú v `src/validate.ts` pomenované konštantami —
   sú to vedomé rozhodnutia, nie technické detaily.

   **Brána sa nesmie dať oslepiť.** Keď je v dosahu spisu čo i len jeden
   nečitateľný záznam, zápis do L3 sa odmietne — nástroj nevie, či v ňom nie je
   subjekt, ktorého identifikátory by inak strážil. Obsidian pridá viacriadkový
   `aliases:`, súbor sa nedá prečítať, a bez tohto pravidla by prameň s IČO
   toho klienta prešiel bez slova. Zápis do L2 to nezdržuje.

   **Politika kancelárie sa týka len mien.** `leak_name_severity: warning`
   s povinným `leak_name_reason` v `okf.config` zníži zhodu celého mena na
   varovanie. IČO, rodné číslo a dátum narodenia sa zmäkčiť nedajú: to nie je
   prah, to je únik.

Podporovaná zápisová cesta je `planWrite() → applyRecordWrite()`. Nechráni pred
úpravami vykonanými mimo nej priamo v súboroch.

### Zhoda s Open Knowledge Format

Priečinok `memory/` je **bundle podľa [Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format) v0.2** — vendor-neutrálnej
špecifikácie Google Cloud pre agentmi čitateľné znalosti. Znamená to, že spis
prečíta ktorýkoľvek nástroj, ktorý OKF pozná, bez nášho SDK.

- `index.md` a `log.md` sú **rezervované názvy** (malými písmenami); všetko
  ostatné v bundle je koncept s povinným poľom `type`
- koreňový `index.md` nesie `okf_version`
- odkazy sú **markdown cesty**, nie `[[…]]`
- neznáme kľúče vo frontmatteri sa **zachovajú**, dokument sa neodmieta
- `sources[]` so stabilným `id` a **atribúcia tvrdenia** poznámkou `[^id]`;
  `verified[]` ako zoznam overení

Dve odchýlky sú vedomé a sú v [`OKF-ZHODA.md`](OKF-ZHODA.md) aj s dôvodmi:
rozbitý odkaz a neznámy `type` u nás nie sú tolerované, lebo v spise nejde
o „nedopísanú znalosť", ale o vadu.

### Napojenie na existujúci Obsidian vault

Pamäť je markdown v priečinku spisu, vault je priečinok markdownu — napojenie
je preto konfigurácia, nie most. Stačí `Office/memory/` v koreni vaultu
a jeden riadok `client_path: AK/*/*` v `okf.config`; karty `klient.md` sa doň
nesypú. Projekcie používajú prenosné Markdown odkazy na súbory. Obsidian je voliteľný
editor; čítanie a zápis CLI ho nevyžadujú.

Overené na vaulte s 88 908 súbormi. Podrobne: [`OBSIDIAN-VAULT.md`](OBSIDIAN-VAULT.md).

### Keď sa zo zápisu má stať agentná práca

Trvalé poverenie v `Office/okf.config` sa od 1. 12. 2026 (koord. #115) nepoužíva:
súbor vie zapísať aj agent, takže nie je schválením advokáta. Zápis do L1 a L3
agent len navrhne. Podrobne: [`AGENTNI-ZAPISY.md`](AGENTNI-ZAPISY.md).

## Priečinok kancelárie sa volá `Office`

Rozhodnutie z callu 11. 9. 2026: strojová vrstva — názvy súborov, priečinkov
a odkazov — je po anglicky, aby ten istý kontrakt uniesol slovenčinu, češtinu
a neskôr poľštinu; obsah zápisov ostáva v jazyku advokáta. `_kancelaria`
z augusta sa **ďalej rozpozná** (čítanie aj zápis), nový koreň sa ale zakladá
už len ako `Office/`.

## Čo jadro zapisuje do spisu

```
Office/
└── memory/          ← L1 pravidlá a poučenia + L3 právne pramene

klient/
├── client.md
├── memory/          ← subjekty a AML preverenia
└── <oblasť>/spis/
    ├── matter.md    ← karta veci (staršie spis.md) (novy-spis) — iba čítame
├── _STATUS.md       ← ľudské rozhranie; prepisujeme LEN medzi markermi
├── BRAIN.md         ← vstupný bod pre agentov (nikdy neprepíšeme existujúci)
    ├── _STATUS.md   ← ľudské rozhranie; prepisujeme LEN medzi markermi
    ├── BRAIN.md     ← vstupný bod pre agentov
    └── memory/      ← obsah veci (L2)
        ├── index.md ← generovaný register
        └── D-001-*.md
```

V `_STATUS.md` sa prepisuje výlučne obsah medzi `<!-- okf:render:*:start -->`
a `<!-- okf:render:*:end -->`. Fáza, Ďalší krok a vlastné sekcie advokáta
prechádzajú nedotknuté. Opakované spustenie nič nezmení.

Bloky: `parties` (strany zo subjektov, rodné číslo maskované), `facts` (každý
riadok pravdy veci je fakt, `[^id]` sa premení na odkaz na prameň; tvrdenia
strán za nimi), `deadlines`, `timeline`, `tasks`, `documents` (dôkazy a kde
ležia — URL registra alebo súbor vo veci, cesta relatívna k priečinku veci),
marker-only `records` a `evidence_matrix`. Aliasy nadpisov sedia aj na šablónu
Fázy A (`## 1. Strany`, `## 2. Fakty veci`, `## 6. Kľúčové dokumenty`) —
`retrofit` ich nájde a doplní markery.

Markery nesú kanonické názvy (`deadlines`, `timeline`, `records`), takže spis,
ktorý zmení jazyk, si projekciu neroztrhá.

## CLI

Bez `--apply` je každý príkaz iba náhľad.

```bash
node bin/okf-memory.ts read     <spis>           # plný kontext + Revision ID: sha256
node bin/okf-memory.ts aml      <spis>            # subjekty a stav preverenia
node bin/okf-memory.ts validate <spis>            # exit 1 pri chybe
node bin/okf-memory.ts sync     <spis> [--apply]  # projekcia do _STATUS.md, index.md a log.md
node bin/okf-memory.ts init     <spis> [--sk] [--apply]

# Zápis záznamu — jediná zápisová hranica pre agenta
node bin/okf-memory.ts write <spis> --file navrh.md --reason "…" [--apply]   # L1/L3 len náhľad

# Úprava: povinná pôvodná revízia z read, aj pri náhľade bez --apply
node bin/okf-memory.ts write <spis> --file navrh.md --reason "…" --if-revision <sha256> [--apply]
```

`write --apply` v tom istom kroku obnoví `memory/index.md` a `memory/log.md`
a v spise, ktorý `_STATUS.md` už má, aj jeho projekciu (koord. #121). Keď sa
projekcia obnoviť nedá (napr. nadpis bez markerov), záznam ostane zapísaný
a výstup nesie `UPOZORNENIE` s pokynom na `sync --apply`. Zápis cez hostiteľa
appky mení iba schválený súbor záznamu.

### Úplné čítanie a odovzdanie kontextu

Na začiatku čítaj `BRAIN.md`, `_STATUS.md` a `okf-memory read <spis>`.
`read` vypisuje celý obsah záznamov všetkých typov v rozsahu vec + klient +
kancelária, revíziu každého záznamu a prípadný `VSTUPY.md`. Index a status sú
pomocné projekcie, nie úplné odovzdanie. Nespracované riadky `pending`, chyby
čítania a zdroje odovzdaj ďalšiemu agentovi výslovne. Citácie overuj v origináloch.
Maskujú sa vybrané štruktúrované polia; voľný text nie je automaticky anonymizovaný.

`read`, `aml` a `validate` pri neúplnej pamäti vracajú kód **1** s problémami.
`sync` ani jednotlivé projekčné API neprepíšu výstup z rozsahu s nečitateľným
záznamom alebo kolíziou ID. Dostupné záznamy možno čítať, ale neúplný výsledok
neznamená „žiadne ďalšie úlohy“. Po oprave zopakuj čítanie, validáciu a synchronizáciu.

### Revízia návrhu a súbeh zápisov

Pred prípravou úpravy si uchovaj `Revision <ID>: <sha256>` z `read` a načítaj
zdrojový súbor. Návrh nerob z maskovaného výpisu. Hash pokrýva kanonický obsah
záznamu vrátane metadát a histórie, okrem odvodeného `truth_digest`.
Existujúci záznam možno cez CLI upraviť iba s jeho pôvodným `--if-revision`;
nový záznam token nepotrebuje. Pod zámkom sa pred uložením opäť porovná celý
pôvodný obsah. Samotný deň `updated` už nerozhoduje o konflikte.

Pri odmietnutí načítaj nový stav, zosúlaď vecné zmeny a priprav nový návrh a diff.
Nevymeň iba revízny token na starom návrhu. `updated` neposúvaj späť; opakovaná
úprava v dnešný deň môže ponechať dnešný dátum. CLI neposkytuje mazanie; knižničný
delete diff kontroluje pôvodný obsah a vyžaduje výslovné schválenie človeka.

### Overenie v kokpite

Chýbajúce `generated`, obyčajné `verified` ani úspešný validátor nie sú potvrdenie
človekom. `verified[].type` rozlišuje `human` a `machine`; staré overenie bez typu
sa zobrazuje ako neurčené. Schválenie zápisu nie je overenie
obsahu ani potvrdenie lehoty.

Pre potvrdenie konkrétneho termínu vyžaduje kokpit jedno overenie s `type: human`,
neprázdnym `by`, platným ISO `at`, presným `deadline` z `deadlines` a `truth`
zhodným s aktuálnym parsovaným textom Truth. Deň `at` nesmie predchádzať dňu
`updated`. Ďalšie termíny tým potvrdené nie sú. Po zmene textu alebo dátumu sa
staré potvrdenie na nový údaj neprenesie. Príklad polí je v [SKILL.md](SKILL.md#overenie-a-potvrdenie-konkrétnej-lehoty).
Tieto polia zachytávajú deklarované overenie, neautentifikujú človeka.

## Vývoj

Balíček je **bez runtime závislostí** a je členom pnpm workspace (`lawoss/*`
v `pnpm-workspace.yaml`) — závislosti drží koreňový `pnpm-lock.yaml`.

```bash
pnpm install --filter @lawoss/okf-pamat   # z koreňa repa alebo z tohto priečinka
pnpm test        # node --test
pnpm typecheck
```

Beží na Node 24+ (natívne spúšťanie TypeScriptu, žiadny build krok).


### Integrácia preambuly (21. 9. 2026)

`preamble` vypíše pravidlá, poučenia a zakázané/prekonané pramene; pri neúplnom
čítaní vráti kód 1. Rovnaký prehľad je na začiatku `read`, po ňom zostáva celý
obsah všetkých záznamov. Existujúci natívny handoff ho tak prenesie bez ďalšieho
hooku či paralelnej pamäte. Opis je pomôcka na orientáciu, nie filter čítania.

Nové a upravované `authority` potrebujú `source`, `verified_via`, `verified_at`;
kontrola platí aj pre náhľad a schválenie ju neobíde. Sú to tvrdenia o preverení,
CLI samo nevolá register ani neoveruje obsah citácie. Staršie záznamy bez polí
zostávajú čitateľné a synchronizovateľné; `validate` ich označí na doplnenie.
Prameň doplň až po skutočnom overení, s novým riadkom histórie a aktuálnou revíziou.


### Ručný stav a aktuálnosť

`okf-memory read` prenáša aj ručné časti `_STATUS.md` (Fázu, Ďalší krok a vlastné poznámky), takže sa dostanú do natívneho checkpointu. Generované bloky sa v tomto výpise neopakujú; plné zdrojové záznamy zostávajú súčasťou čítania. Neúplné/duplicitné markery vyvolajú viditeľnú chybu čítania.

Pole `manual_updated: YYYY-MM-DD` vo frontmatteri označuje deklarovaný dátum poslednej vecnej kontroly ručného obsahu. Aktualizuje ho autor pri kontrole Fázy a Ďalšieho kroku. `sync` ho nemení; pôvodný `updated` ani čas zmeny súboru ho nenahrádzajú. Nová šablóna má prázdne `manual_updated`; existujúci súbor sa automaticky nedatuje.

Chýbajúci, neplatný či budúci dátum znamená neznámu aktuálnosť. Novší dátum `updated` v načítanej pamäti znamená starší ručný stav. Ani platný dátum nedokazuje ľudské schválenie alebo kontrolu všetkých externých podkladov; zmeny v ten istý deň a plná rekonciliácia vstupov zostávajú mimo tejto kontroly. Kokpit upozorňuje na neznámy/starší ručný stav a odkazuje na `_STATUS.md`.
