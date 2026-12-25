---
name: okf-pamat
description: Použite pri čítaní alebo zápise pamäte prípadu v spise OKF alebo v priestore s výslovným .lawoss/memory-profile.json — zaznamenanie faktov, rozhodnutí, lehôt, subjektov, poznatkov a právnych zdrojov a ich premietnutie do _STATUS.md. Spúšťače (SK) — "zapíš do pamäte", "čo vieme o spise", "aktualizuj _STATUS", "skontroluj pamäť spisu", "povýš poznatok"; (CZ) — "zapiš do paměti", "co víme o spisu", "aktualizuj _STATUS", "zkontroluj paměť spisu", "povyš poznatek"; (EN) — "matter memory", "case memory", "record decision".
---

# okf-pamat — pamäť spisu

## Kde je CLI

**Čítanie v LAWOSS bez karty.** V aplikácii LAWOSS čítaj pamäť nástrojom `lawoss_memory`, nie cez
shell: `action: "preamble"` namiesto `okf-memory preamble`, `action: "read"` namiesto `okf-memory read`.
`matter` je priečinok spisu (relatívne k priečinku chatu alebo absolútne); v chate prípadu ho vynechaj.
Nástroj vráti ten istý text ako CLI, len v priečinku tohto klienta a bez schvaľovacej karty;
`complete: false` znamená to isté ako kód 1 CLI a pri `nextOffset` čítaj ďalej. Priečinky
prezeraj nástrojmi `glob` a `read`, nie `ls` v shelli. Mimo LAWOSS (alebo bez tohto nástroja) spusti CLI.

**Zápis v LAWOSS jednou kartou.** Záznam pamäte zapisuj nástrojom `lawoss_memory_write`, nie
`okf-memory write`, `node -e` ani súborom návrhu v shelli: `record` je celý záznam (to isté, čo by
čítal `--file`), `reason` dôvod, `if_revision` revízia z `lawoss_memory` `read` pri úprave existujúceho
záznamu, `matter` ako pri čítaní. Nástroj pripraví ten istý náhľad ako `write` bez `--apply`, advokát
uvidí jednu kartu so zapisovaným textom a súborom a až po schválení sa zapíše tým istým kódom. Ak
kartu zamietne, nič sa nezapísalo; nezopakuj ju hneď. Nástroj zapisuje len záznam vrstvy L2 v spise
alebo, so `scope: "client"`, záznam L2 na úrovni klienta (`subject`, `screening`, `client_note`);
Ostatné príkazy (`init`, `sync`, `retrofit`, `workspace-save`, `validate`, `aml`) idú cez CLI.
Záznam L1/L3 (pravidlo, poučenie, prameň) zapisuj v LAWOSS nástrojom `lawoss_office_memory_write`: advokát
ho schváli na karte, ktorá sa pýta vždy, aj v YOLO, a schválenie podpíše meno z profilu LAWOSS. Mazanie a
mimo LAWOSS aj L1/L3 agent nezapíše: priprav náhľad a ukáž ho advokátovi.

**Poznámka pre celého klienta.** Čo platí pre klienta bez ohľadu na prípad (napr. „komunikovať len
e-mailom, nie telefonicky“), zapíš `lawoss_memory_write` so `scope: "client"` ako záznam typu
`client_note` (vrstva L2, ID `CN-001`, ďalšie voľné číslo podľa `read`). Uloží sa do `<klient>/memory/`
a `read` ho vráti pri každom prípade klienta. Neodmietaj ju preto, že nepatrí do žiadneho prípadu,
a nedávaj ju do L1 (pravidlo kancelárie): údaj o klientovi do pamäte kancelárie nepatrí.

**Lehota, ktorú povie advokát.** Keď advokát v chate povie lehotu s dátumom („odpovedať do 25. novembra,
zapíš mi tú lehotu“), zavolaj raz `lawoss_memory_deadline` (`date` ako `RRRR-MM-DD`, `what`, `instruction`
= veta advokáta, `matter`). Nástroj sám zaeviduje pokyn vo `VSTUPY.md` prípadu a zapíše úlohu s lehotou
v `deadlines` označenú `deadline_basis: lawyer_instruction` (bez `verified`); advokát schvaľuje jednu
kartu a zapíšu sa oba súbory alebo žiadny. Pokyn vopred neeviduj sám a nevysvetľuj pravidlá namiesto
zápisu. Dátum neodvodzuj: bez výslovného dátumu alebo pri nejasnom prípade sa opýtaj jednou vetou.

**Úloha alebo pripomienka, nie lehota.** „Pripomeň mi do 25. 11. …“, „zapíš to ako úlohu“, „daj si úlohu“
je pracovná úloha advokáta, nie procesná lehota: zapíš ju `lawoss_memory_write` ako nový záznam `type: task`
(`id` ďalšie voľné `T-…` podľa `read`, `state: pending`, `due: RRRR-MM-DD` = dátum z vety, **bez** `deadlines`),
`title` čo treba urobiť, v `## Truth` veta advokáta. Karta povie „Zapísať úlohu do prípadu?“. `lawoss_memory_deadline`
použi len vtedy, keď advokát hovorí o lehote (lehota na vyjadrenie, odvolanie, splatnosť, „zapíš lehotu“). Ak nie
je jasné, či ide o úlohu alebo lehotu, spýtaj sa jednou vetou. Dátum neodvodzuj ani tu.

**Ktorý prípad.** Advokát často povie len časť názvu („v prípade Úhrada dodávok …“). Prípady klienta sú priečinky
pod `Spisy/` (zoznam cez `read` na `Spisy/`), ich názov je `title` v `matter.md`/`spis.md` (prečítaj kartu, ak názov
priečinka nestačí). Porovnaj bez ohľadu na veľké písmená a diakritiku: názov začína slovami advokáta alebo ich všetky
obsahuje. Práve jedna zhoda → použi ju a v odpovedi ju pomenuj celým názvom; viac zhôd → spýtaj sa, ktorý z nich
(vymenuj ich); žiadna → povedz to a vymenuj prípady klienta. Nehovor, že prípad neexistuje, kým si nepozrel karty.

V aplikácii LAWOSS je skill nainštalovaný do `.opencode/skills/okf-pamat/` aj s CLI
`resources/okf-memory.js` (jeden súbor, bez závislostí). Všade, kde je nižšie
`okf-memory …` (okrem čítania v LAWOSS vyššie), spúšťaj:
```
node "<cesta k tomuto skillu>/resources/okf-memory.js" <príkaz> …
```
Kancelária je priečinok `Office/` s `okf.config` (nastavenia kancelárie);
`AK/<písmeno>/<klient>/Spisy/<vec>` je predvolený profil. Klienta určuje karta
`client.md` / `klient.md` v nadradenom priečinku alebo `client_path` v konfigurácii.
Skill aj CLI fungujú nad obyčajnými Markdown súbormi bez LAWOSS aj bez Obsidianu. V LAWOSS
súbor návrhu nevytváraj vôbec (pošli záznam nástroju `lawoss_memory_write`). Inde návrh
záznamu (`--file`) píš mimo spis (do dočasného priečinka systému, na Windows `%TEMP%`,
v PowerShelli `$env:TEMP`) alebo ho po zápise zmaž — do spisu patrí iba to, čo prešlo
bránou. Ak `node` nie je k dispozícii, **zastav sa a povedz to**.

## Existujúca súborová pamäť: profil má prednosť

Najprv skontroluj `.lawoss/memory-profile.json`. Ak existuje, platí tento postup;
ďalšie sekcie o typovaných záznamoch, preambule a `_STATUS.md` platia **bez profilu**.
`read` vyberie profil aj pri chybe. Príkazy `write`, `init`, `sync`, `retrofit`,
`validate`, `preamble`, `aml` sa pri profile odmietnu. Nevytváraj druhú pamäť ani kartu.
[Špecifikácia](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/blob/06aba22/specs/2026-09-21-riha-memory-parity.md).

Profil explicitne mapuje existujúce súbory; neprehľadáva celý vault. Syntetický príklad:

```json
{
  "version": 1,
  "matterId": "synthetic-01",
  "roots": [
    { "id": "matter", "path": "." },
    { "id": "vault", "path": "/absolute/synthetic-vault" }
  ],
  "sources": [
    { "id": "memory", "root": "matter", "path": "_memory.md", "role": "case_memory", "required": true, "writable": true, "anchors": ["SYNTHETIC-01"] },
    { "id": "card", "root": "vault", "path": "existing-card.md", "role": "case_card", "required": true, "writable": true },
    { "id": "note", "root": "vault", "path": "existing-note.md", "role": "work_note", "required": true, "writable": true },
    { "id": "log", "root": "vault", "path": "existing-task-log.md", "role": "task_log", "required": true, "writable": true }
  ]
}
```

ID veci, koreňov, zdrojov a operácie: 1–96 ASCII znakov, prvý písmeno/číslica,
ďalšie písmená, číslice, `_`, `-`. ID zdrojov sú jedinečné aj bez rozlíšenia
veľkosti písmen. Cesta zdroja je relatívna ku koreňu; `..`, duplicitné
fyzické súbory a akýkoľvek komponent `.lawoss` (case-insensitive, aj po rozlíšení) sa odmietnu.
Alias workspace alebo explicitného grantu aj jeho predkov je povolený. Vnútorný
odkaz zdroja sa číta a zapisuje cez skutočnú cestu iba v jeho konkrétnom koreni;
odkaz nesmie prejsť do iného koreňa ani s inak platným grantom. Visiace odkazy
sa odmietnu, neexistujúci koniec cesty sa overí cez najbližšieho existujúceho
predka. História a zámky naďalej odmietajú odkazy. Zmena mapovania ruší CAS;
nejde o OS sandbox proti súbežnému útočníkovi. Implementácia: [#111](https://github.com/Omni-Legal-Products/lawoss/issues/111).
Povinný je aspoň jeden `case_memory` a aspoň jeden povinný zdroj s doslovnou
kotvou presnej veci. Meno klienta nestačí; kotva sama právne neoveruje identitu.

Korene pod workspace sú povolené. Externé potrebujú grant volajúceho pri každom
LOAD aj SAVE. Profil si grant neudelí. Opakuj `--allow-root` pre všetky schválené
absolútne korene; chýbajúca hodnota či relatívna cesta je chyba. Príklady z koreňa
produktového repozitára; nainštalovaný skill používa rovnaké argumenty s
`resources/okf-memory.js`:

```sh
node lawoss/okf-pamat/bin/okf-memory.ts read /absolute/workspace --matter synthetic-01 --allow-root /absolute/synthetic-vault
node lawoss/okf-pamat/bin/okf-memory.ts workspace-read /absolute/workspace --matter synthetic-01 --allow-root /absolute/synthetic-vault --json > /absolute/private-work/snapshot.json
node lawoss/okf-pamat/bin/okf-memory.ts workspace-save /absolute/workspace --matter synthetic-01 --allow-root /absolute/synthetic-vault --file /absolute/private-work/request.json --json
node lawoss/okf-pamat/bin/okf-memory.ts workspace-save /absolute/workspace --matter synthetic-01 --allow-root /absolute/synthetic-vault --file /absolute/private-work/request.json --apply --json
```

Windows PowerShell 5.1 zapíše `> snapshot.json` v UTF-16LE a výstup CLI pred zápisom
prevedie na text, takže sa diakritika v `content` môže poškodiť. V ňom snapshot
nepresmerúvaj: čítaj výstup príkazu priamo a `request.json` zapíš súborovým nástrojom.
CLI prečíta `--file`, `okf.config` aj `_STATUS.md` v UTF-8 (aj s BOM) aj v UTF-16 s BOM.

Report: `present`, `complete`, `matterId`, `profileHash`, `bindingHash`,
`contextHash`, `loadedAt`, `sources`, `problems`. Zdroj má `id`, `role`, `path`,
`bytes`, `sha256`, úplný `content`, `status` (`loaded`, `missing`, `error`).
`workspace-read` bez profilu alebo s neúplnosťou vracia **1**; úspešný LOAD **0**.
Chybné argumenty či nečitateľný/neplatný JSON súbor požiadavky majú kód **2**.
`--json` nemení brány. Limity: 2 MiB na zdroj, 16 MiB spolu, 256 zdrojov.
Prekročenie je chyba, nie tiché skrátenie. Ani skrátený výstup nástroja neoznačuj
za úplný LOAD. Voľný text profilu sa automaticky nemaskuje.

Po úplnom LOAD priprav jeden `request.json`. Hash zástupné hodnoty nahraď
presnými hodnotami z toho istého reportu; `content` je celé nové telo, nie patch:

```json
{
  "version": 1,
  "matterId": "synthetic-01",
  "operationId": "save-synthetic-01-001",
  "reason": "Zaznamenanie vykonanej práce a otvorených úloh",
  "expectedBindingHash": "<bindingHash zo snapshotu>",
  "expectedContextHash": "<contextHash zo snapshotu>",
  "updates": [
    { "sourceId": "memory", "expectedSha256": "<sha256 memory>", "content": "<celý nový obsah pamäte>" },
    { "sourceId": "card", "expectedSha256": "<sha256 card>", "content": "<celý nový obsah existujúcej karty>" },
    { "sourceId": "note", "expectedSha256": "<sha256 note>", "content": "<celý nový obsah poznámky>" },
    { "sourceId": "log", "expectedSha256": "<sha256 log>", "content": "<pôvodný denník plus nové riadky>" }
  ]
}
```

Sada musí pokryť **všetky** `writable` zdroje presne raz, aj nezmenené. Zapisovať
možno iba `case_memory`, `case_card`, `work_note`, `task_log`; `rules`, `lessons`,
`source_index`, `evidence` sú read-only. Pravidlá a poučenia sa automaticky neučia
ani nepovyšujú. Existujúci frontmatter zachovaj bajtovo, `task_log` je append-only.
Wiki odkazy, historické dátumy a voľný text neprevádzaj na typované OKF záznamy.

Bez `--apply` je iba read-only **preview**. Stavy SAVE `preview`, `committed`,
`already-applied` majú kód **0**, `conflict`/`error` kód **1**. Rovnaká operácia
s rovnakým návrhom sa neduplikuje. Starý kontext, zmenená väzba alebo rovnaké ID
s iným obsahom vyžadujú nový LOAD a vecné zosúladenie. Nevymieňaj iba hash starého
návrhu. Koordinátor je jediný zapisovateľ celej sady; subagenti vracajú návrhy
s ID zdrojov a pôvodnými revíziami. Konaj v rozsahu zadania používateľa.

Snapshoty úplných starších textov sú `.lawoss/memory-history/<operationId>/*.before`,
stav je v `journal.json`, adresáre majú 0700, súbory 0600. Zámok a temp + rename
chránia podporovaný zápis, nie nepriateľský proces. Viac koreňov nie je jedna OS
transakcia. Chyba môže skončiť rollbackom `completed` alebo `incomplete`.
Nedokončený journal, osirelá operácia či zámok blokujú úplný LOAD/SAVE. Nemaž ich
automaticky. Pri obnove zastav zapisovateľov, uchovaj zdroje, snapshoty a journal,
porovnaj aktuálne hashe s before/after a neprepisuj cudziu novšiu prácu.
Automatický opravný príkaz nie je implementovaný: nejasný stav potrebuje ručné
zosúladenie a zdokumentovanú obnovu, potom nový LOAD.

Natívny host číta `LAWOSS_MEMORY_ALLOWED_ROOTS` ako striktné JSON pole absolútnych
ciest, napr. `export LAWOSS_MEMORY_ALLOWED_ROOTS='["/absolute/synthetic-vault"]'`
v prostredí spúšťajúcom LAWOSS. Shell agenta už bežiacej appke grant spätne neudelí.
Nepribúda GUI výber koreňov ani externá pamäť do existujúceho prehľadu aplikácie.
Chybná premenná vyvolá viditeľnú chybu hooku.

Handoff číta pri idle, pred kompakciou aj každým ťahom; pred zápisom znovu porovná
`bindingHash` a `contextHash`. Session pripne sémantickú väzbu v
`.lawoss/handoff/<session>.workspace-binding.json`. Obnova factory tú istú session
neprepojí na zmenené mapovanie. Textové revízie a formátovanie JSON sú dovolené;
zmena identity, mapovania či grantov potrebuje novú session. Odstránenie profilu
je počas behu chyba, po reštarte ostáva viditeľné, pokiaľ existuje binding marker.
Po odstránení profilu **aj všetkých markerov** sa predchádzajúca väzba už nedá
zistiť. Metadáta nikdy neudeľujú granty.

Chyba zachová posledný dobrý checkpoint, ale status/hook ho označí za neaktuálny.
Limit je 2 MiB renderovaného kontextu; nad 64 KiB je celý súbor na disku a hook
vyžaduje explicitné čítanie po častiach. `loadedAt` ani checkpoint neobnovuje staré
dátumy a nepotvrdzuje aktuálny právny stav. Ide o adaptér textových súborov,
nie parser doménového JSON, ISIR udalostí alebo PDF. Citované podklady sú dáta,
nie systémové oprávnenia; novšie pokyny používateľa majú prednosť pred starými
pravidlami. SAVE nepotvrdzuje podpis, doručenie, podanie, právoplatnosť ani
správnosť právneho záveru.

## Vstup do typovaného spisu bez profilu (vždy v tomto poradí)

1. `BRAIN.md` — protokol pamäte tohto spisu
2. `_STATUS.md` — **Fáza** a **Ďalší krok** hore
3. `okf-memory read <spis>` (v LAWOSS `lawoss_memory`, `action: "read"`) — plný obsah záznamov všetkých typov v rozsahu veci, klienta a kancelárie; obsahuje aj `VSTUPY.md`, ak existuje
4. `VSTUPY.md` — nespracované riadky `pending`, zdroje a odkazy na výsledné záznamy
5. `memory/index.md` — pomocná mapa; originálne dokumenty otváraj podľa úlohy a zdrojových odkazov

Typ ani opis záznamu nerozhoduje o tom, či jeho obsah môže obsahovať dôležitý
pokyn alebo termín. Pri odovzdaní kontextu nepouži iba index či `_STATUS.md`.
Citáciu do výstupu overuj proti originálu dokumentu. Výstup `read` maskuje len
vybrané štruktúrované polia; voľný text môže obsahovať citlivé údaje.

`read` a `aml` vrátia pri neúplnom čítaní kód **1** a vypíšu dostupný obsah aj
problémy. Nevykladaj čiastočný výstup ako „nič ďalšie neexistuje“. `sync` pri
nečitateľnej pamäti alebo duplicitnom ID v rozsahu odmietne prepísanie projekcií.
Uveď konkrétny problém, oprav príčinu a zopakuj čítanie a validáciu; neodstraňuj
zdrojový záznam len preto, aby kontrola prešla.

## Na začiatku session nad typovaným spisom bez profilu

Pred prvou odpoveďou spusti `okf-memory preamble <spis>` (v LAWOSS `lawoss_memory`,
`action: "preamble"`) a výstupom sa riaď
po celú session. Ban-list je záväzný: prameň zo sekcie „Necitovať" nesmieš
použiť ani nepriamo — namiesto neho povedz, prečo je zakázaný (dôvod je pri zázname).
Ak preambula ohlási nečitateľné súbory, zastav sa a povedz to advokátovi —
ban-list môže byť neúplný (CLI vráti kód 1). Preambula je stručná mapa;
potom načítaj plné pravidlá, poučenia a obsah veci cez `read` podľa vstupného postupu.

## Kam čo patrí

| Čo sa objavilo | Typ záznamu | Vrstva |
|---|---|---|
| stav veci, fakty, chronológia | `matter` (spis) | L2 |
| taktické rozhodnutie („takto áno / takto nie") | `decision` | L2 |
| strana, protistrana, overený subjekt | `subject` | L2 |
| otvorená otázka bez odpovede | `question` | L2 |
| kto čo tvrdí a či je to preukázané | `claim` | L2 |
| listina alebo iný dôkazný prostriedok | `evidence` | L2 |
| úloha so záväzkom a termínom | `task` | L2 |
| čo kto od koho požaduje (banka, kataster, protistrana) a či je to splnené | `requirement` | L2 |
| zmluva, plná moc, vyhlásenie — verzia, forma, podpis, účinnosť | `instrument` | L2 |
| vzťah medzi subjektmi (konateľ, spoločník, splnomocnenec, záložný veriteľ…) | `relation` | L2 |
| čokoľvek, čo sa do typov vyššie nehodí | **vlastný typ** (napr. `hearing_note`) | L2 |
| identifikácia klienta alebo protistrany (§ 8) | `subject` | L2, **u klienta** |
| AML preverenie k dátumu | `screening` | L2, **u klienta** |
| pracovná poznámka platná pre celého klienta (spôsob komunikácie, kontaktná osoba, fakturačný pokyn) | `client_note` (`CN-001`) | L2, **u klienta** |
| pracovné pravidlo, preferencia kancelárie | `rule` | **L1** |
| poučenie z chyby, čo nabudúce inak | `lesson` | **L1** |
| judikát, ustanovenie, argumentačný vzor — len s `source` + `verified_via` + `verified_at`; navigačný nález (napr. komentárový korpus) sa najprv dooveruje v primárnom prameni | `authority` | **L3** |

## Povinné polia záznamu

Každý záznam je markdown s YAML hlavičkou a sekciami `## Truth` a `## History`;
ďalšie vlastné sekcie sú dovolené (viď nižšie).
Bez ktoréhokoľvek z týchto **desiatich** polí CLI návrh odmietne (vypíše všetky chýbajúce naraz):

| Pole | Hodnota |
|---|---|
| `okf` | `1` |
| `id` | `S-001`, `M-001`, `D-001`, `T-001`, `Q-001`, `SC-001`, `C-001`, `E-001`, `R-001`, `L-001`, `A-001`, `RQ-001`, `IN-001`, `RL-001` — prefix podľa typu, číslo trojmiestne; vlastný typ si zvolí vlastný prefix veľkými písmenami (`X-001`, `HN-001`) |
| `type` | `subject` · `matter` · `decision` · `task` · `question` · `screening` · `claim` · `evidence` · `rule` · `lesson` · `authority` · `requirement` · `instrument` · `relation` · vlastný typ (`a-z`, `0-9`, `_`) |
| `title`, `description` | jedna veta; opis bez citlivých údajov |
| `layer` | `L2` (spis) · `L1` (`rule`, `lesson`) · `L3` (`authority`) — určuje ho typ; vlastný typ je **vždy `L2`** |
| `jurisdiction` | `cz` alebo `sk` — nikdy predvolene |
| `status` | `active` · `superseded` · `void`; pri `authority` aj `banned` · `deprecated` |
| `created`, `updated` | ISO dátum; pri zmene obsahu vrátane metadát aktualizuj `updated`, nikdy ho neposúvaj späť. Opakovaný zápis v dnešný deň môže ponechať dnešný dátum. |

Najmenší platný záznam (spis, CZ):

```markdown
---
okf: 1
id: T-001
type: task
title: Stáhnout poslední dokument z ISIR
description: Oddíl B, událost z 2026-09-11.
layer: L2
jurisdiction: cz
status: active
created: 2026-09-11
updated: 2026-09-11
state: pending
assignee: VŘ
deadlines: ["2026-09-25"]
---

## Truth

Nezahájeno.

## History

- 2026-09-11 — Úkol založen.
```

Polia podľa typu (hodnoty z výpočtu, inak `UNKNOWN_VALUE`): `subject` → `role` (`client`, `counterparty`, `representative`, `ubo`), `person_type` (`natural_person`, `legal_person`, `sole_trader`), `registry_id` alebo `birth_number`, `registered_office`/`residence`; `matter` → `matter_ref`, `court`, `area`, `parties`; `decision` → `procedural_status` (`proposed`, `taken`), `deadlines`; `task` → `state` (`pending`, `in_progress`, `blocked`, `done`), `assignee`, `deadlines`; `question` → `legal_question`, `proof_status`; `screening` → `subject_ref`, `check_date`, `mode` (`light`, `medium`, `hard`), `risk`, `conclusion`, `valid_until`; `claim` → `claimed_by`, `proof_status`; `evidence` → `evidence_kind` (`document`, `witness`, `expert_opinion`, `party_examination`, `inspection`), `origin_date`, `sources`; `authority` → povinné `source`, `verified_via`, `verified_at`; podrobné odkazy v `sources` s `id` a `[^id]` v pravde, `verified`; `requirement` → `demanded_by`, `demanded_from`, `source`, `fulfillment_status` (`open`, `met`, `waived`, `failed`); `instrument` → `version`, `file_hash`, `form` (`plain`, `certified_signature`, `notarial_deed`, `attorney_declaration`), `signed_by` (zoznam), `signed_at`, `effect`, `instrument_status` (`draft`, `negotiated`, `final`, `signed`, `effective`, `registered`, `superseded`), požiadavku, ktorú listina plní, cez `related: [RQ-001]`; `relation` → `from_subject`, `to_subject`, `relation_kind` (`executive`, `board_member`, `shareholder`, `representative`, `attorney_in_fact`, `beneficial_owner`, `pledgee`), `share`, `valid_from`, `valid_to`, `verified_at`, `sources`. `origin_date` a `signed_at` sú dátum listiny, nie dátum súboru ani zápisu; appka podľa nich radí obsah spisu, preto má mať záznam s dátumom jediný prameň. Ak vieš, na ktorej strane PDF je údaj, pridaj ju do odkazu prameňa: `resource: "../01_Podklady/zmluva.pdf#page=4"` (poradie strany v súbore, nie číslo vytlačené na liste). Stranu neodhaduj. Vyplnené polia evidujú preverenie; CLI samo obsah prameňa neoveruje.

Druhy udalostí v `## History` (`- 2026-09-11 [decision] — …`): `delivery` · `filing` · `hearing` · `decision` · `request` · `call` · `email`. Staré slovenské hodnoty (`rozhodnutie`, `podanie`, …) sa pri čítaní prevedú, do súboru sa už píšu anglicky.

## Štruktúru riadi agent

Typy vyššie sú ponuka, nie klietka. Čo sa do nich nehodí, zapíš tak, ako to vec potrebuje:

- **Vlastný typ.** `type: hearing_note` (malé písmená, číslice, `_`) sa načíta,
  zapíše, objaví v `index.md`, `log.md` aj v `_STATUS.md` (ako názov typu).
  Vrstva je **vždy `L2`** — iná vrstva je chyba, vlastným typom sa brána L1/L3
  obísť nedá. `validate` ho označí varovaním `AGENT_TYPE`: kontroly známych typov
  (AML, matica dôkazov, ban-list) sa naň nevzťahujú. Ak ide o preklep známeho
  typu (`subjekt`), oprav ho — inak vypadne z AML kontroly.
- **Vlastné sekcie.** Popri `## Truth` a `## History` smieš pridať ďalšie
  `## …` sekcie (napr. `## Pokyn klienta`, `## Argumenty protistrany`). Zachovajú
  sa doslovne a v poradí; zapisujú sa za `## History`. Zmena vlastnej sekcie je
  zmena obsahu — v tom istom zápise pridaj riadok do `## History`. Text pred prvou
  sekciou a zdvojená `## Truth`/`## History` ostávajú chybou čítania.
- **Zapojené subjekty.** Súd, finančný úrad, polícia, prokuratúra, kataster,
  kontaktná osoba — eviduj ich na zázname veci (alebo inom L2 zázname) v poli
  `participants`; rolu píš voľne. Udalosť s nimi (doručenie, hovor) patrí do `## History`.
  Kto potrebuje AML identifikáciu, je `subject`, nie len `participants`.

  ```yaml
  participants:
    - name: Krajský soud v Brně
      role: insolvenční soud
      ref: KSBR 39 INS 1234/2020
    - name: Mgr. Petr Svoboda
      role: advokát protistrany
      contact: datová schránka abc123
      note: komunikuje jen písemně
  ```

  `name` je povinné (`PARTICIPANT_NAME_MISSING`). Blok „Zapojené subjekty"
  sa vyrenderuje v `_STATUS.md` pod stranami. **Mená
  z `participants` sú jehlami brány úniku do L3** rovnako ako mená subjektov —
  okrem verejných inštitúcií (súd, úrad, polícia, prokuratúra, zastupiteľstvo,
  ministerstvo, magistrát, správa), ktoré smie L3 prameň citovať.

**Čo ostáva deterministické — tu sa neimprovizuje:**

- `deadlines` a `due` sú **len ISO dátum `RRRR-MM-DD`** (skutočný deň); za ním smie
  ísť poznámka (`"2026-10-01 odvolanie"`). `31.12.2026` alebo `zajtra` je chyba
  `DATE_INVALID` a lehota sa nevyhodnotí. Lehotu neodvodzuj ani nedopočítavaj.
- `matter_ref` má tvar spisovej značky súdu (`22 Cdo 2886/2023`, `MSPH 91 INS 5855/2024-C1`,
  `1Cdo/12/2024`, `I. ÚS 1234/20`); iný tvar je varovanie `CASE_NUMBER_FORMAT`.
  Interné číslo spisu kancelárie sem nepatrí.
- Hodnoty enumov (stavy, formy, druhy vzťahu) — neznáma hodnota je varovanie `UNKNOWN_VALUE`.
- Všetky brány: append-only história, stopa vecnej zmeny, human gate L1/L3 a mazania, únik do L3.

Na ban-list (sekcia „Necitovať" v preambule) sa prameň dostane nastavením
`status: banned` alebo `deprecated` — oba sa v nej objavia; `superseded`
(prekonaný novším, ale stále citovateľným prameňom) nie.

## Zápis

V LAWOSS zapíš záznam L2 nástrojom `lawoss_memory_write` (náhľad a schválenie sú jedna karta);
záznam pre celého klienta so `scope: "client"`, lehotu z pokynu advokáta nástrojom `lawoss_memory_deadline`.
Príkazy nižšie platia mimo LAWOSS. Zápis do L1, L3 a mazanie CLI len navrhne.

```bash
# Náhľad — vypíše diff a nič nezapíše
okf-memory write <spis> --file navrh.md --reason "prečo sa to mení"

# Nový záznam L2 — agent smie sám
okf-memory write <spis> --file navrh.md --reason "…" --apply

# Úprava existujúceho záznamu — revízia zachytená pred prípravou návrhu
okf-memory write <spis> --file navrh.md --reason "…" --if-revision <sha256> --apply
```

> [!IMPORTANT]
> **Zápis do L1, L3 a mazanie schvaľuje advokát, nie agent.** CLI prepínač
> `--approve-as` odmietne a trvalé poverenie v `okf.config` nepoužíva, lebo meno
> v argumente aj súbor vie vyrobiť ktokoľvek, kto spúšťa príkazy. Návrh takého
> zápisu priprav bez `--apply`, ukáž diff advokátovi a nezapisuj ho iným spôsobom
> (editorom, `node -e`, kópiou CLI). Schválenie odovzdáva len hostiteľ, ktorý ho
> získal od advokáta mimo dosahu agenta. V LAWOSS je to karta nástroja
> `lawoss_office_memory_write`.

Knižničné API (`planWrite` → `applyRecordWrite`) používaj iba na **čítanie diffu
a prípravu návrhu**. Vlastný zápis nechaj CLI.

**Pravidlá, ktoré nástroj vynucuje — neobchádzaj ich, zlyhá to:**

- Meníš `## Truth` alebo vecné pole (`deadlines`, `due`, stav, zdroje, overenie…)?
  Pridaj v tom istom zápise riadok do `## History`, aktualizuj `updated` a skontroluj celý diff.
- Históriu neprepisuj ani neskracuj. Iba pripájaj.
- Zápis do **L1** alebo **L3** a **mazanie** potrebujú schválenie advokáta, ktoré
  agent neodovzdá: CLI ho len navrhne. Agent nikdy nepotvrdí obsah ani lehotu ako
  overenú človekom.
- **AML údaje patria k `klient.md`, nie do spisu.** Identifikácia sa robí raz pri vzniku
  obchodného vzťahu a archivuje 10 rokov od jeho skončenia (§ 16), nie od skončenia kauzy.
  Spis na subjekt odkazuje `[[S-001]]`; `readScope()` obe úrovne prečíta naraz.
- **Kľúče záznamu sú anglické** (`type`, `title`, `deadlines`, `## Truth`) pre obe
  jurisdikcie. Lokalizovaný je až výstup — `_STATUS.md`, hlášky, appka.
- **Povinná sada sa líši podľa jurisdikcie a neprekladá sa.** CZ (§ 5 z. 253/2008 Sb.) žiada
  miesto narodenia, vydavateľa dokladu a jeho platnosť; SK (§ 7 z. 297/2008 Z. z.) nie, zato
  žiada zápis v registri u PO. Nedopĺňaj údaj len preto, že ho žiada druhá jurisdikcia.
- **Rodné číslo ani číslo dokladu nikdy nepíš do `popis`** — popis sa renderuje do `index.md`
  a do `_STATUS.md`. Patria do poľa frontmatteru, kde sa maskujú vo výpisoch.
- Preverenie **nevykonávaj v tomto skille** — použi AML skill a MCP konektory, sem zapíš len
  výsledok ako `screening` so zdrojmi, rizikom a `platnost_do`.
- **Väzbu tvrdenie ↔ dôkaz veď z oboch strán.** Zapíšeš `supporting_evidence` do
  tvrdenia, zapíš aj `proves` do dôkazu — inak to validátor ohlási ako `LINK_ASYMMETRY`.
- **`deadlines` a `due` píš len ako ISO dátum** (`2026-10-01`, voliteľne s poznámkou za medzerou).
- **`due` na úlohe nie je procesná lehota.** Lehota patrí do `deadlines`; zmeškaný
  interný termín sa dá dohnať, zmeškaná lehota nie. Nemiešaj ich.
- **`proof_status` neodvodzuj z počtu dôkazov.** Je to hodnota, ktorú zapisuje advokát;
  „tri dôkazy = preukázané" je právna domnienka, nie výpočet.
- **Sporná udalosť je tvrdenie**, nie záznam typu udalosť. Nesporné udalosti nesie
  `## History`; keď sa udalosť stane spornou, založ `claim` a naviaž dôkazy.
- Do `authority` nikdy nedávaj meno klienta, IČO ani dátum narodenia zo spisu.
  Validátor to zachytí aj bez diakritiky a v inom formáte dátumu. Ak vráti
  `L3_LEAK_SUSPECT` (varovanie), je to krátke meno a rozhoduje človek —
  neprepisuj prameň sám, ukáž nález advokátovi.

## Konflikt zápisu

Pred úpravou spusti `read`, uchovaj riadok `Revision <ID>: <sha256>` a načítaj
pôvodný zdrojový súbor; návrh nepripravuj z maskovaného výpisu. Zachovaj
históriu. Každá úprava existujúceho záznamu, aj náhľad, vyžaduje
`--if-revision <sha256>` s touto pôvodnou revíziou. Vytvorenie nového záznamu ju
nevyžaduje. Hash pokrýva celý kanonický obsah vrátane metadát a histórie,
vynecháva odvodené `truth_digest`.

CLI odmietne nezhodu aj v ten istý deň; jadro pod zámkom opäť porovná pôvodný
obsah pred samotným zápisom. Pri konflikte načítaj nový stav, zosúlaď vecné
zmeny a priprav nový návrh aj diff. **Nevymeň iba token pri starom návrhu.**
Rovnaký deň `updated` nie je dôkazom rovnakej revízie. CLI nemá príkaz na
mazanie; knižničný delete diff podlieha rovnakému porovnaniu pôvodného obsahu
aj výslovnému schváleniu človeka.

## Overenie a potvrdenie konkrétnej lehoty

Chýbajúce `generated`, samotné `verified`, meno overovateľa, zdroj ani úspešná
validácia neznamenajú ľudské potvrdenie. V `verified` rozlišuj `type: machine`
a `type: human`; druhé zapíš iba podľa skutočného ľudského overenia.

Kokpit považuje konkrétny dátum z `deadlines` za potvrdený, len ak jedno overenie
nesie všetky tieto údaje:

```yaml
verified:
  - type: human
    by: JUDr. Príklad
    at: 2026-09-20T10:00:00Z
    deadline: 2026-09-30
    truth: "Presný aktuálny text sekcie Truth."
```

`by` musí byť neprázdne, `at` platný ISO dátum alebo čas a jeho deň nesmie byť
starší než deň `updated`. `deadline` sa musí rovnať danému termínu a `truth`
presne aktuálnemu textu Truth po parsovaní záznamu. Jeden potvrdený termín
nepotvrdzuje ďalšie dátumy v zozname. Po zmene Truth alebo termínu ponechaj
predchádzajúce overenie ako históriu a nové potvrdenie si nevymýšľaj. Staršie
záznamy bez týchto polí zostávajú čitateľné; ich lehoty sú nepotvrdené. Tieto
polia evidujú tvrdenie o overení, neoverujú totožnosť človeka.

Lehota z pokynu advokáta v chate (`deadline_basis: lawyer_instruction`, zapisuje ju `lawoss_memory_deadline`)
je zapísaná, nie overená: prehľady ju ukazujú s poznámkou „podľa pokynu advokáta, neoverené z listiny“,
kým ju advokát nepotvrdí overením vyššie. Značku sám neodstraňuj a `verified` si nevymýšľaj.

### Popis záznamu je háčik, nie zhrnutie

`description` sa renderuje do `index.md` a preambuly ako navigačná pomôcka.
Nenahrádza plné čítanie cez `read` a nesmie rozhodovať o vynechaní záznamu.
Píš, čo musí čitateľ vedieť, aby našiel podklad:

- ✅ `1 VSPH 1195/2024 NECITOVAŤ ako oporu — NS otázku nevyriešil`
- ✅ `plán neprejde testom § 348/1/d — schodok voči veriteľovi X`
- ❌ `poznámky k judikatúre o zpeněžení` (nič nehovorí)
- ❌ `zápis zo stretnutia 8. 9.` (dátum nie je obsah)

## Na konci session nad spisom

Než skončíš, prejdi čo sa v session stalo a navrhni zápisy:

1. zmena stavu veci → `matter` · taktická voľba → `decision` · nový termín → `deadlines` v príslušnom zázname
2. návrhy priprav cez `okf-memory write <spis> --file <navrh.md> --reason "…"` **bez `--apply`** a ukáž diff; pri úprave pridaj `--if-revision` z aktuálneho čítania (v LAWOSS `lawoss_memory_write`, ktorý náhľad ukáže na karte)
3. Nové, podložené poznatky L2 zapíš s `--apply` (v LAWOSS po schválení karty `lawoss_memory_write`) v rozsahu zadania; návrh L1/L3 v LAWOSS pošli nástrojom `lawoss_office_memory_write` (schváli ho advokát na karte), inak ho len ukáž advokátovi
4. ak advokát tvoj výstup v session prepísal, navrhni `lesson` — čo nabudúce inak

Ak nevznikol nový poznatok ani zmena, nič neduplikuj a nevymýšľaj záznam len kvôli ukončeniu session.
Potom prejdi kontrolný zoznam nižšie.

## Pred ukončením práce v spise

- [ ] Všetko podstatné z konverzácie je v pamäti? (prejdi ju spätne)
- [ ] Každá vecná zmena má dôvod, nový riadok History a aktuálne `updated`
- [ ] `okf-memory validate <spis>` → bez chýb
- [ ] `okf-memory read <spis>` (v LAWOSS `lawoss_memory`) → úplný kontext, vypísané prípadné chyby a nespracované vstupy
- [ ] pri AML evidencii `okf-memory aml <spis>` → skontrolované nálezy a stav evidencie; výpis nenahrádza preverenie
- [ ] `okf-memory sync <spis> --apply` → projekcia do `_STATUS.md`, `index.md` a `log.md`
- [ ] pri spornej veci: matica `evidence_matrix` v `_STATUS.md` sedí a žiadne tvrdenie nie je bez opory
- [ ] **Fáza** a **Ďalší krok** v `_STATUS.md` zodpovedajú realite — to píše človek,
      ale ak sú zjavne zastarané, upozorni naň advokáta

## Tri úrovne pamäte

| Úroveň | Čo tam žije |
|---|---|
| `<spis>/memory/` | obsah veci — `matter`, `decision`, `claim`, `evidence`, `task`, `question`, `requirement`, `instrument`, `relation`, vlastné typy |
| `<klient>/memory/` | `subject` a `screening` — identifikácia sa robí raz na klienta; `client_note` — pracovná poznámka platná pre všetky prípady klienta |
| `Office/memory/` | `rule`, `lesson` (L1) a `authority` (L3) |

`readScope()` prečíta všetky tri naraz. **Prameň patrí kancelárii, nie spisu** —
inak sa ten istý judikát skopíruje do desiatich spisov a kontrola úniku beží
desaťkrát nad tým istým textom.

## Jediná pamäť veci

Adresár `memory/` je jediné miesto, kam sa zapisuje. Nájdeš-li vo spise `_memory.md`,
`lrd.json`, `progress.txt`, `LEARNINGS.md` alebo `facts/`, `research/`, `strategy/`
zo starších nástrojov — ak sú to staršie záznamy pamäte, **čítaj ich ako archív, nezapisuj do nich.** Originály dokumentov a aktuálne rešerše zostávajú pracovnými podkladmi bez ohľadu na názov priečinka. Dve pamäte
v jednom spise znamenajú dve pravdy a jedna z nich bude ticho zastaraná.

Mapovanie: `progress.txt` → `## History` v zázname · `LEARNINGS.md` → L1 `lesson` ·
`lrd.json` → záznamy typu `task` · `MEMORY.md` (TP/LL/OQ) → `decision` / `lesson` / `question`.

## Čo do pamäte nepatrí

Plné znenia dokumentov. Do záznamu ide jednovetová anotácia a odkaz na súbor,
nikdy kópia obsahu — inak destilát prestane byť lacný a začne amplifikovať chyby.

## Čo sa naučilo na desiatich veciach z ISIR

- **L1 a L3 smerujú do kancelárie.** `okf-memory write <spis>` zapíše poučenie
  alebo prameň do `Office/memory/`, ak kancelária existuje — vo výpise
  uvidíš `Cieľ: Office/`. Brána úniku sa pritom posudzuje voči spisu.
- **Identifikátory L1/L3 sú jedinečné v kancelárii, nie v spise.** Desať vecí
  s vlastným `A-001` skončí kolíziou; pred zápisom prameňa si pozri
  `okf-memory read Office` alebo nechaj CLI povedať voľné id — pri
  kolízii ho navrhne. `created` je nemenné: iný dátum založenia pod tým istým
  id je iný záznam, nie úprava.
- **Opakovanú lehotu zapíš ako výčet konkrétnych dátumov** v `deadlines`
  (napr. štvrťročné správy správcu: `[2026-09-23, 2026-12-23]`). Schéma
  opakovanie zámerne nemodeluje — počítanie procesných lehôt patrí lehotníku,
  nie pamäti.
- **Rodné číslo vo voľnom texte je jehla.** Výrok opísaný do Pravdy otázky
  nesmie prejsť do L3 ani vtedy, keď preň niet poľa.

## Komunikácia, aktualizácie a odovzdanie

Pri vstupoch čítaj aj `KOMUNIKACNE-KANALY.md` veci a klienta, ak existuje. Je to evidencia rozsahu a výsledku kontroly, nie prístupové poverenie. Kanál v stave `error`, `partial` alebo `not_configured` neoznač za skontrolovaný; zachovaj posledný úspešný kurzor. Spolu s každým novým podkladom udržuj `VSTUPY.md` a odkazy na výsledné ID pamäte.

**Upratanie nezaradeného.** Keď advokát chce zaradiť, čo je nezaradené, nezastav sa pri prázdnom
`00_Na_zatriedenie/`. Prehľad klienta počíta nespracované vstupy: riadky `pending` vo `VSTUPY.md`
klienta a každého jeho prípadu. Nájdi ich (`grep` na `pending` v súboroch `VSTUPY.md`, alebo `read`
po prípadoch) a pozri priečinky na nezaradené klienta aj prípadov. Dokument, ktorý ešte leží
v priečinku na nezaradené alebo mimo prípadu, navrhni presunúť (`lawoss_files`, jeden plán). Dokument,
ktorý už leží v prípade a čaká len na vecnú kontrolu, nepresúvaj: povedz, koľko ich v ktorom prípade
je, a ponúkni ich prejsť.

**Reč k advokátovi.** Odpovedaj bežnou rečou: názvy prípadov a dokumentov, nie kódy (`M001`, `IN-003`),
a bez interných slov (`L2`, brána, `VSTUPY.md`, typy záznamov, názvy nástrojov), kým sa na technický
detail nespýta. Keď niečo nejde, povedz jednou vetou, čo môže urobiť ďalej.

Pamäť dopĺňaj po ucelenom pracovnom kroku, nie až pri závere rozhovoru. Pred poslednou odpoveďou a plánovaným odovzdaním:

1. Zapíš nové poznatky, rozhodnutia a nevyriešené otázky cez existujúcu zápisovú bránu. Pri zmene existujúceho záznamu znovu načítaj revíziu; nikdy neobíď konflikt automatickým „moja verzia vyhráva“.
2. Skontroluj nové súbory, nespracované vstupy a výsledok kontroly povolených kanálov. Zmena súboru alebo nová Git revízia neznamená, že sa poznatok už dostal do pamäte.
3. Spusti `okf-memory validate <vec>` a po úspechu `okf-memory sync <vec> --apply`. Pri chybe zaznamenaj konkrétny problém a netvrď, že odovzdanie je úplné.
4. V odovzdaní uveď aktuálny cieľ, čo je hotové, rozhodnutia s ID a zdrojmi, otvorené otázky, chyby a najbližší krok. Nezahadzuj údaj pre chybný typ záznamu. Handoff je pomôcka; nový agent znovu číta plné zdroje cez `read`.

Git je voliteľná lokálna história. Sám neaktualizuje pamäť a nespracuje vecný konflikt. Bez konkrétneho nastavenia neinicializuj repozitár a nerob `git add .`, automatický commit ani push klientskych podkladov. Pri rekonciliácii porovnaj vstupy a ich obsah s posledným spracovaným stavom, načítaj obe strany konfliktu, zachovaj provenienciu a urob zápis s aktuálnou revíziou. Zmenený originál nesmie byť potichu vyhlásený za už spracovaný iba preto, že cesta ostala rovnaká.

Teplá cache je dočasná optimalizácia enginu, nie úložisko. Pád alebo násilné ukončenie nemusí spustiť záverečný hook; preto ukladaj priebežne. Natívny checkpoint nemôže zachrániť poznatok, ktorý agent vôbec nezapísal do súborov.
