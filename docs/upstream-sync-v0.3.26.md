# Upstream sync v0.3.26

Zlúčenie upstream release `v0.3.26` (`1549ba163`, 8. 12. 2026) do LAWOSS `dev` (`e82e3078e`, po #683). Predchádzajúci sync bol `v0.3.9` (#386, #387, 9. 11. 2026); medzi nimi je 89 upstream commitov. MČ 9. 12. 2026 zvolil jeden krok priamo na v0.3.26, nie etapy. Dokument zaznamenáva merge a overenie pre review. Nevydáva release, nenasadzuje službu ani nemení inštalované pluginy.

## Čo prináša upstream v0.3.10 až v0.3.26

| Oblasť | Upstream | V LAWOSS |
|---|---|---|
| Výkon a štart | #596 výkonnostný balík, #603 prázdny rám pri štarte, #607 rýchlejšie prihlásenie, #429 a #423 dávkové načítanie dlhých chatov | Prevzaté |
| Chat | #481 a #491 chybové karty s opakovaním, #477 tiché zotaviteľné chyby nástrojov, #601 až #604 návrhy ďalších promptov, #456 a #449 prílohy z projektu | Prevzaté; LAWOSS karta odmietnutia AI hraníc má prednosť pred chybou (`aiBoundariesRefusal`) |
| Dokumenty a PDF | #440 PDF do 1 GiB, #418 a #420 OCR, #430 DOCX obrázky | Prevzaté; DOCX editor ostáva **eigenpal 1.8.3** |
| Úložisko projektov | #405, #444 lokálne úložisko projektov v priečinku aplikácie, presun obsahu, natívne výstupné súbory nástrojov | **Vypnuté** (`LAWOSS_LOCAL_PROJECT_STORAGE=false`): spisy ostávajú v priečinku klienta, `config.lawossProjectsRoot` drží pôvodný koreň |
| Engine na požiadanie | `engineProjectsOnDemand` (konfigurácia enginu len pre používané projekty) | **Vypnuté** (`engineProjectsOnDemand = false`), LAWOSS rozpočet MCP rieši `engine-mcp-budget.ts` |
| Back Office, evidencia času, fakturácia | #399, #438, #463, #472, #474 | Kód prevzatý, v LAWOSS **skrytý**: trasy `/back-office/*`, `/time/*`, karty nastavení `time-tracking` a `billing`, položky lišty; nástroje Back Office v engine odstránené |
| Žiadosti, podpora, Stripe | #595 Requests, #413 a #459 platby, #436 plány Plus/Pro/Max | **Skryté** (`/requests`, ponuka podpory, `isCommercialSurfaceHidden("support")`) |
| Asistent | #492 Asistent v hlavnej lište | Skrytý ako doteraz (`navAssistant` cez `isCommercialSurfaceHidden("assistant")`) |
| Účet Eigenwelt | #416, #458 regionálne platformy EU/US | Nečíta sa bez `LAWOSS_EIGENWELT_ACCOUNT=1`; nový súbor adries `packages/types/src/eigenwelt-deployment.ts` je v `ALLOWED` stráže |
| Data service | #487, #488, #495 vlastný server firmy | Kód prevzatý, bez pripojenia firmy nečinný |
| Engine | http-policy.7: `session.relocate`, odkazy na súbory v histórii, výstupné súbory projektu | **Neprevzaté**: derivát ostáva `2.1.4-legalwork.lawoss-project-stop.1` (nad http-policy.4), pretože všetky tri zmeny slúžia vypnutému úložisku projektov |
| CI | #370, #460 nová architektúra CI | **Neprevzaté**: `.github/**` a `scripts/ci/**` ostávajú na LAWOSS verzii (izolovaný macOS runner, ADR 0023). Z upstreamu prevzaté len `scripts/ci/run-tests.mjs`, `timing.cjs`, `portable-assets.mjs` a `sandbox-test-files.mjs`, ktoré volajú `package.json` a skripty buildu desktopu |
| Prihlásenie Claude Pro/Max | upstream ho nemá | Ostáva odstránené (#683) |

## Riešenie konfliktov

Skúšobný merge do `e82e3078e`: 211 konfliktných súborov, 589 blokov (najviac `apps/server/src/server.ts` 41 a `apps/server/src/routes/files.ts` 26). Riešené po skupinách (server, appka, desktop, testy) podľa `PATCHES.md`. Pravidlo: LAWOSS invarianty (AI hranice, filesystem boundary, OKF, RAM rozpočet, skrytie komerčných plôch, lokalizácia SK/CS) ostávajú, upstream vylepšenia sa preberajú okolo nich.

Najdôležitejšie rozhodnutia:

- **Stavový riadok** (#454, #477, #494): upstream ho v0.3.26 zrušil. LAWOSS ho ponecháva (stav enginu, opakovanie štartu, chýbajúci priečinok klienta): `ShellConfig.statusBar`, props `legalworkServerStatus`, `mcpConnectedCount`, `statusBar` v `SessionPage` a `useMcpConnectedCount` v `session-route.tsx`.
- **Vyradený bezplatný tarif** (#231): upstream odstránil migráciu, ktorá maže uloženú voľbu `eigenwelt-free`/`opencode`. LAWOSS ju v `session-route.tsx` ponecháva.
- **Ponechané LAWOSS verzie:** vyhľadávanie obsahu, supervisor, oprava runtime poskytovateľa, `artifact-panel.tsx` (upstream vylepšenia cache presunuté do `artifact-query.ts`), `welcome-route.tsx`, `updater.mjs`, Word doplnok (15 s poll).
- **Upstream asistent v bočnom paneli** (`AssistantNavigation`) zanikol; LAWOSS blok v `app-sidebar.tsx` odstránený, Asistent ostáva skrytý v `MainActionRail`.
- **OpenUI katalóg:** upstream nahradil `example` textom `contentGuidance`; z pravidiel vypadol odkaz na nástroje Back Office, ktoré LAWOSS nemá.
- **Podpora pri štarte:** runtime DB LAWOSS vyžaduje úplný `ServerConfig`, preto `readStartupSupport` a `startupRequestsAccount` skladajú konfiguráciu cez `resolveServerConfig`.
- **Rozpoznávanie rečníkov:** upstream sťahoval modely popri inom modeli prepisu; LAWOSS volanie odstránil (stráž `check-no-eigenwelt.mjs`).
- **Preklady:** 256 nových kľúčov viditeľných plôch je preložených do SK a CS. Menné priestory skrytých plôch (`back_office`, `timesheets`, `timeWorkspace`, `timeChat`, `invoiceReview`, `requests`, `support`, `ai_plans`) ostávajú po anglicky (`HIDDEN_UNTRANSLATED_NAMESPACES` v `scripts/lawoss-i18n-missing.ts`); 44 kľúčov, ktoré upstream zrušil, je odstránených.
- **Šablóny projektov:** predvolené šablóny ostávajú textové, bez väzieb na Back Office (veci, klienti, organizácie ako záznamy), lebo Back Office je skrytý.
- **Zlyhaný krok nástroja:** ostáva viditeľne označený (LAWOSS #427); upstream tiché zotaviteľné chyby (#477) ho neskrývajú.
- **Komentár modelu:** pri zlučovaní snímky chatu sa komentár (OpenAI `phase: commentary`) páruje len s komentárom, inak sa po konci ťahu zobrazil dvakrát (#269).
- **Editor Wordu:** nový nástroj `inapp_docx_preview` len číta, karta schválenia sa pri ňom neukazuje; `inapp_docx_suggest_change` vyžaduje `documentId` a `draftRevision`.
- **Konfigurácia enginu:** ostáva úplná publikácia pre všetkých klientov, prevzaté je zlučovanie po sebe idúcich prestavieb; kombinované balíky pluginov sa nestavajú.
- **Proces servera:** upstream v0.3.26 spúšťa server v samostatnom utility procese. LAWOSS ostáva predvolene `in-process`, lebo štartovacia správa neprenáša hostiteľské háčiky LAWOSS (ID a mená klientov, `appFiles`, opätovné pripojenie priečinka) a ďalší proces by zaťažil limit 2 GB RAM. Prepínač `LEGALWORK_SERVER_PROCESS=utility` ostáva.

## Stráže

- `check-no-eigenwelt.mjs`: `ALLOWED` doplnený o `eigenwelt-deployment.ts`, `support-contact-actions.tsx`, User-Agent v `ris-client.ts` a vývojový `dev-electron-regions.mjs`; pravidlo týždennej kontroly Marketplace sleduje nový zoznam `producerStops` v `startServer`.
- Pomocník (`lawoss/user-guide/screens.mjs`): nové upstream trasy a karty sú `null` (skryté).
- `opencodeVersion` bez zmeny.

## Overenie

Linux x64 (cloud kontajner), Node 22.23.5, pnpm 11.4.0, Bun 1.4.4.

### Testy

| Sada | Pred syncom (`e82e307`) | Po syncu |
|---|---|---|
| Appka, `node ../../scripts/ci/run-tests.mjs app` | 0 zlyhaní | 4 784 prešlo, 24 preskočených, 2 chyby: chýbajúci `xlsx` (prostredie) a jedna opravená po behu (`OPENCODE_ZEN_PROVIDER_ID`, overené samostatne) |
| Server, `bun test src` (základ) / `run-tests.mjs server` | 34 zlyhaní, všetky z prostredia (root, chýbajúci Node desktopu, sieť) | pred poslednými opravami 46 zlyhaní, z toho 16 rovnakých ako pred syncom; opravené súbory prechádzajú samostatne |

**Preskočené upstream testy** majú pri sebe komentár `LAWOSS v0.3.26:` s dôvodom (28 súborov). Väčšina testuje funkcie, ktoré LAWOSS zámerne vypína alebo skrýva: projekty na požiadanie, lokálne úložisko projektov, Asistent, Back Office a evidenciu času, podporu a plány Eigenwelt, účet Eigenwelt, kombinované balíky pluginov, upstream reštart enginu (nahrádza ho LAWOSS supervízor #454), a volania hostiteľských trás poverením agenta (bezpečnostná oprava LAWOSS). Komentár **NA POSÚDENIE** majú:

**Preklady skrytých funkcií:** upstream pridal 1185 anglických textov pre Back Office, evidenciu času, kontrolu faktúr, žiadosti, podporu a plány Eigenwelt. LAWOSS tieto funkcie skrýva, preto ich sk/cs nepreklada a kontrola `test:i18n` ich vynecháva (`LAWOSS_HIDDEN_PREFIXES`). Pri sprístupnení funkcie treba preložiť.

- `engine-project.test.ts` (rozhodnutie MČ 9. 12. 2026: zálohovať a obnoviť): vygenerovaný súbor `.opencode/opencode.json` s hlavičkou LegalWork, ktorý sa zmenil mimo appky (ručná úprava, obnovená staršia verzia, iná inštalácia s rovnakou cestou knižnice), inštalácia s potvrdenkou odloží do súkromnej zálohy `native-project-projection-recovery` a vytvorí nanovo. Súbor z inej inštalácie s inou knižnicou ide do archívu `.foreign.jsonc` (#509). Súbor bez hlavičky ostáva nedotknutý a hlási konflikt, inštalácia bez potvrdenky nič neprepíše. Oba testy sú zapnuté.
- `project-sync.test.ts`: firemná synchronizácia projektov cez platformu Eigenwelt (v LAWOSS vypnutá) nezapíše pri vypnutom úložisku `syncProjectId` do kópie.
- `session-history-revert.test.ts`: Späť pri chate dlhšom ako okno posledných správ.

**Serverové testy z prvého úplného behu (9. 12.):** opravené alebo vedome označené. Opravy: vlastný zápis projekcie nehlási obnovenie (`own-workspace-writes.ts`), odtlačky nových postupov, lenivé načítanie `postal-mime` a textov skillov, front správ po reštarte (chyba prerušenej správy nahradí pauzu z reštartu), odpojenie MCP bez obnovy lokácie ako upstream, fixture nových testov s LAWOSS kontraktmi (životnosť runtime DB, tajomstvo agenta, `/agent/file-workspace`). Preskočené ako skryté funkcie: Back Office (4), textové šablóny projektov (2), lokálne úložisko (`workspace-activate`, `plugin-import-lifecycle`, `wiki/store` migrácia), `engine-location-access`, `office-plugin-shared` (LAWOSS zoznam bez cache). **Rozhodnuté MČ 9. 12.:** upstream prestal pri príkaze na tomto počítači pýtať sieťové pravidlo `webfetch`; LAWOSS to prevzal, upstream test beží.

| Príkaz | Výsledok |
|---|---|
| `pnpm install --frozen-lockfile --lockfile-only` | v poriadku (2080 položiek, supply-chain politika prešla) |
| `pnpm --filter legalwork-server typecheck` (tsc) | v poriadku |
| `pnpm --filter @legalwork/app typecheck` | v poriadku okrem `xlsx` (pozri obmedzenia) |
| `pnpm --filter legalwork-server build` | v poriadku |
| `pnpm docs:check` | v poriadku (55 súborov) |
| `node lawoss/scripts/check-no-eigenwelt.mjs` a jeho test | v poriadku, 25/25 |
| `node scripts/i18n-audit.mjs --ci` | v poriadku |

### Obmedzenia overenia

- `cdn.sheetjs.com` je v kontajneri blokovaný proxy. `pnpm-lock.yaml` sa preto pregeneroval bez balíka `xlsx` a záznamy `xlsx` sa doň vrátili bajtovo z upstream zámku (rovnaký tarball 0.20.3 a integrity ako pred syncom). Typecheck appky hlási len chýbajúci modul `xlsx`.
- Bez Node 24, macOS a Windows: desktopový smoke test, zabalená appka a izolovaný macOS runner ostávajú pre CI a pre MČ.
- Engine derivát sa nemenil, natívny build enginu sa nespúšťal.

## Otvorené po syncu

1. Prevziať upstream CI a preniesť doň LAWOSS smerovanie izolovaného macOS runnera.
2. Preniesť patch `lawoss-project-stop` nad http-policy.7 (potrebný macOS build enginu), ak sa LAWOSS rozhodne pre lokálne úložisko projektov. Až potom bude fungovať aj zobrazenie histórie s odkazmi na súbory (`fileReferences`, patch `history-file-references`): dovtedy appka načíta históriu chatu vrátane celého obsahu súborov a test `engine-client.released.test.ts` overuje úplnú históriu.
3. Kombinované pluginy enginu z upstreamu posúdiť z hľadiska RAM rozpočtu 2 GB.
4. Preveriť upstream vyhľadávanie názvov súborov (`files/filename-search`) s hranicou priečinka klienta.
5. User-Agent RIS klienta prepísať na LAWOSS.
6. Windows (portable-windows): po syncu je časť serverových testov na runneri windows-2022 4 až 8× pomalšia ako na dev (medián všetkých testov 1,1×), napr. `lawoss-documents` s 500 záznamami 10 s → 24 až 30 s, registrácia a obnova klientov, runtime konfigurácia OpenCode. Test `serve-node` „streams raw HTTP envelopes beyond the former 256 MiB ceiling“ stojí celých 10 s (dev 0,34 s), Bun 1.4.2 aj 1.4.4; presun testu strict portu nepomohol. Na Linuxe sa časy nemenia. Limit dvoch testov dokumentov je dočasne 60 s. Príčinu treba nájsť na Windows (kandidáti: nové sondy cloudových priečinkov a pinovanie `project-availability`, `windows-native`).
7. Native ISIR (nepovinné): na Linuxe po prepnutí servera na `in-process` (4c1b368) prešiel štart aj prípad 1/10, predtým padal štart na `/api/info` 404 (18c4bf9). Na Windows štart stále padá: `/api/info` vracia 503 `opencode_unavailable` pri zaregistrovanom klientovi (`registered=true count=10`, b38323f), engine klienta sa teda nespustí alebo appka nemá jeho adresu; žiadna požiadavka na engine neodišla. Linux deterministicky (3 behy) padá v prípade 2/10 na `Native live lifecycle revision includes busy/idle`: väzba generovania sa dokončí zo snímky, ale živé udalosti `busy` a `idle` druhého klienta sa k nej nedostanú. Na dev (e82e307, základ syncu) ISIR na Linuxe prechádza, ide teda o regresiu syncu. Kandidáti: odložené zatvorenie prúdu udalostí (`SYNC_RELEASE_GRACE_MS`) a nová logika `seedSessionState` v `session-sync.ts`. Beh nad bc48849 ukázal `revision=0 phase=completed`: k väzbe druhého klienta nedorazila ani jedna živá udalosť stavu, dokončila ju len snímka. **9. 12. Majo rozhodol: v tomto syncu sa ISIR neopravuje, rieši ho Vojta (VŘ).** Od 6617447 padá na Linuxe aj Windows pri štarte na `/api/info` 503 `opencode_unavailable`.

**Zrušenie streamu udalostí (LAWOSS test `opencode-proxy-cancellation`):** od v0.3.26 všetky okná zdieľajú jedno predplatné udalostí enginu (`engine-events.ts`), ktoré drží aj serverový sledovač relácií. Odchod okna preto nezatvára upstream spojenie; test overuje nový kontrakt (jedno spojenie pre všetky okná, prežije odchod okna, ostatné okná dostávajú udalosti). Zrušenie požiadavky pred hlavičkami ostáva overené na `session/.../message`.

**Telemetria OpenUI (stráž analytiky):** v0.3.26 začal baliť `views/openui.ts` a pluginy s `@openuidev/lang-core` 0.4.1, ktorý obsahuje predvolený kľúč PostHog a adresu zberu (runtime telemetria len na výslovný súhlas cez `OPENUI_RUNTIME_TELEMETRY_ENABLED`, inštalačná telemetria v `postinstall`). Podľa rozhodnutia MČ z 5. 10. 2026 je analytika vypnutá natrvalo: `patches/@openuidev__lang-core@0.4.1.patch` odstráni kľúč a adresu a `isTelemetryDisabled` vracia vždy `true` (vypne aj inštalačnú telemetriu). Pri zmene verzie balíka patch obnoviť.

**Sandbox (agent-sandbox/service):** jedna karta LAWOSS pre príkaz bez sandboxu už nezahŕňa pravidlo `webfetch` (upstream v0.3.26: webfetch riadi webové nástroje, sieť príkazu vie obmedziť len sandbox; karta naďalej hovorí, že príkaz môže ísť na internet). Zapamätané „vždy“ opäť pokrýva aj podúlohy toho istého chatu (upstream rozsah podľa koreňa chatu, ktorý sa pri zlúčení stratil); karta pre celý počítač alebo iného klienta sa naďalej nepamätá.
