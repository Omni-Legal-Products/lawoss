# Plán videotestování testovací aplikace LAWOSS Rust

Stav: schváleno uživatelem 2. 1. 2027, sestaveno z kódu větve `rust/test-app` (HEAD `9657ec320`+). Každý bod je samostatně ověřitelný: má video, kroky, očekávaný výsledek a odkaz na kód, ze kterého očekávání plyne.

## 0. Pravidla testování

Legenda povinnosti:
- **MUSÍ**: chování plyne přímo z kódu nebo z pravidel projektu; selhání je chyba.
- **MÁ**: očekávané chování podle kódu, ale závislé na prostředí (poskytovatel AI, připojená schránka, síť); selhání zapsat a rozlišit příčinu.
- **NESMÍ**: funkce je v alfě záměrně skrytá (`apps/app/src/lawoss/feature-flags.ts`); test ověřuje, že se neobjeví.

Pravidla natáčení (poučení z 2. 1. 2027, `progress.txt`):
- [ ] 0.1 Natáčí se `screencapture -v -V <s> -x -R60,40,1380,900`; okno LAWOSS Rust má pozici 60,40 a velikost 1380×900. Oprávnění Nahrávání obrazovky a Zpřístupnění má `/usr/libexec/sshd-keygen-wrapper`.
- [ ] 0.2 Syntetický klik: pohyb myši, **pauza ≥150 ms**, stisk 120 ms (`/tmp/clk2`). Bez pauzy se kliky ztrácejí a vznikají falešné nálezy.
- [ ] 0.3 První klik po přepnutí aplikace okno jen aktivuje; před záznamem vždy `activate` a jeden neutrální klik.
- [ ] 0.4 Česká diakritika se vkládá přes `pbcopy` + Cmd+V, ne `keystroke`.
- [ ] 0.5 Každé video se zkontroluje z kontaktního archu (`ffmpeg … fps=12/délka, tile=3x4`) a závěr se zapíše do tabulky výsledků (oddíl 20).
- [ ] 0.6 Nové testovací položky mají předponu `TEST` a v prostoru zůstávají.
- [ ] 0.7 Prostor: „Vojtěch Říha“ (`ws_15d77f02be2a`). Přihlašovací údaje se nikdy nevypisují.
- [ ] 0.8 Každé video se jmenuje `NN-oblast-funkce.mov` a po kontrole se převede na MP4 (`libx264 -crf 26`).

## 1. Spuštění a obal aplikace (Electron)

- [x] 1.1 Video `01-start`: spuštění z `/Applications/LAWOSS Rust.app`. MUSÍ se otevřít okno „LAWOSS Rust“ s úvodní stránkou „Domov“ nebo „Dnes“ a bez chybové obrazovky. Kód: `apps/desktop/electron/lawoss-rust-variant.mjs` (identifikátor `app.lawoss.desktop.rust`, data v `~/Library/Application Support/app.lawoss.desktop.rust`).
- [x] 1.2 Proces Rust serveru běží (`Resources/rust/lawoss-server`) a naslouchá na 127.0.0.1. MUSÍ platit, pokud není `LAWOSS_RUST_FRONT=off` (`rustFrontEnabled()`).
- [x] 1.3 Lišta upozornění „Toto je alfa verze LAWOSS…“ MUSÍ být vidět; po kliknutí na „Rozumím“ MUSÍ zmizet.
- [x] 1.4 Stavový řádek MUSÍ ukazovat „Připojeno MCP: N“ se zelenou tečkou, když jsou MCP servery připojené.
- [x] 1.5 Ladicí port: spuštění s `--remote-debugging-port` NESMÍ otevřít port v zabalené aplikaci (`electron/remote-debugging.mjs`, `app.isPackaged`).
- [x] 1.6 Verze: `CFBundleShortVersionString` MUSÍ odpovídat `LAWOSS_RUST_APP_VERSION` buildu (0.0.7).

## 2. Režim Lite a Pokročilé

- [x] 2.1 Video `02-rezimy`: přepínač „Pokročilé“ vpravo nahoře. V režimu Lite MUSÍ menu obsahovat: Dnes, Lhůty a úkoly, Pošta datových schránek, Paměť, Komentáře, Hledat (⌘K), Klienti se seznamem klientů. Pod klientem: Přehled, Případy, Dokumenty, Chaty. Dole: Nahlásit chybu nebo nápad, Nastavení. Kód: `lawoss/i18n/shell.ts` (`lawoss.lite.nav_*`), `lawoss/lite/client-nav.tsx`.
- [x] 2.2 V režimu Pokročilé MUSÍ přibýt levý pruh ikon (Domov, Klienti, Schránka), v menu Nový chat a Přidat klienta a pod klientem Lhůty, Připojené složky, Tabelární přehled, Úkoly, Pracovní prostor, Soubory a Chaty. Pořadí: `DEFAULT_PROJECT_ORDER` v `react-app/shell/shell-config.tsx`.
- [x] 2.3 Volba režimu MUSÍ přetrvat restart aplikace (akce `lawoss.lite.mode.get/set` v UI control bridge).

## 3. Skryté funkce alfy (negativní testy)

- [x] 3.1 Video `03-skryte`: v menu NESMÍ být Wiki, Kalendář, Plánované, Workflows ani Vyhodnocení. Kód: `UNADOPTED_UPSTREAM_SIDEBAR_ITEMS`.
- [x] 3.2 Pod klientem NESMÍ být Kalendář, Dashboards ani Back Office (`UNADOPTED_UPSTREAM_PROJECT_VIEWS`).
- [x] 3.3 Trasy `/wikis`, `/calendar`, `/scheduled`, `/workspace/:id/calendar`, `/workspace/:id/dashboards`, `/requests`, `/back-office`, `/time` MUSÍ přesměrovat na úvodní stránku režimu (`UNADOPTED_UPSTREAM_ROUTES`). Ověřit přes akci `route.*` nebo odkaz z chatu.
- [x] 3.4 V menu NESMÍ být Recorder, Requests, Back Office ani Time tracking (`HIDDEN_SIDEBAR_ITEMS`).
- [x] 3.5 V Nastavení NESMÍ být záložky Účet (account), Recorder, Asistent, Evidence času ani Fakturace (`HIDDEN_SETTINGS_TABS`).
- [ ] 3.6 Skills `de-civil-deadlines`, `ew-civil-deadlines` a `us-federal-civil-deadlines` MUSÍ být ve výchozím stavu skryté (`UNADOPTED_UPSTREAM_SKILLS`).

## 4. Dnes

- [x] 4.1 Video `04-dnes-prehled`: pozdrav s datem a jménem z nastavení kanceláře a věta o lhůtách. Karty Nejbližší lhůta, Tento týden, Čeká na vás a Registry. Kód: `lawoss/lite/pages/today-page.tsx` (`Tiles`).
- [x] 4.2 Karta Registry MUSÍ ukazovat `ready/total` připravených MCP registrů. Stav „failing“ MUSÍ uvést počet selhávajících (`registersSummary` v `lite/sidebar-model.ts`).
- [x] 4.3 Pás „Příštích 14 dní“ MUSÍ začínat dneškem (`STRIP_DAYS`) a víkendy MUSÍ být tlumené.
- [x] 4.4 Panely „Co hoří“ a „Čeká na vás“ (k zařazení, po termínu, k ověření, k zavedení) a sekce „Pokračovat“ s posledním případem.
- [x] 4.5 (viz výše) Klik na Čeká na vás → k zařazení MUSÍ otevřít třídění vstupů (`roztriedenie`).
- [x] 4.6 Video `05-dnes-mesic`: přepínač Přehled/Měsíc (`ModeSwitch`). Měsíc MUSÍ ukázat velký kalendář s filtry Vše, Lhůty, Pracovní a K potvrzení a vpravo agendu dne a Návrhy k potvrzení (`MonthCalendar variant="full"`).
- [x] 4.7 Šipky MUSÍ posouvat měsíc. Mimo aktuální měsíc se MUSÍ objevit tlačítko „Dnes“ (`lawoss.lite.month_today`).
- [ ] 4.8 Úkol s termínem (TEST 20. 1. a 21. 1. 2027) MUSÍ být vidět v buňce dne. Víc než 3 události MUSÍ ukázat „+N“ (`CELL_EVENTS = 3`).
- [x] 4.9 Klik na den MUSÍ vybrat den a ukázat jeho agendu vpravo. Klik na událost MUSÍ otevřít úkol (`openAppTask`).
- [x] 4.10 Pozor, známé omezení: položky kalendáře prostoru (5 TEST událostí z .ics a položka z 15. 1.) v Měsíci NEJSOU, protože agenda zobrazuje jen lhůty, úkoly a návrhy. Zapsat jako stav, ne jako chybu, dokud nerozhodne MČ.
- [x] 4.11 Chatovací lišta s návrhy („Co mám dnes udělat?“ atd.) MUSÍ po kliknutí na návrh vložit dotaz a otevřít chat (viz oddíl 12).

## 5. Lhůty a úkoly (Lite) a Lhůty (Pokročilé)

- [x] 5.1 Video `06-lhuty`: stránka „Lhůty a úkoly“ s přepínačem Vše/Lhůty/Úkoly, filtrem Klient a malým kalendářem vpravo (`lite/lehoty-dashboard.tsx`, `MonthCalendar variant="compact"`).
- [x] 5.2 Blok „Kontrola lhůty z dokumentu“: výběr případu, profil `cz-civil-appeal · 2026-proposed · právní schválení neuděleno`. Neschválený profil MUSÍ ukázat varování „CZ/SK profily čekají na samostatné právní schválení…“ a potvrzení i export MUSÍ být nedostupné (`LAWOSS_DEADLINE_WORKFLOW=1`, `LAWOSS_DEADLINE_PREVIEW_UNAPPROVED=1` v `lawoss-rust-variant.mjs`, `domains/lehoty/deadline-review.tsx`).
- [ ] 5.3 „Připravit čtení“ nad dokumentem (např. `rozhodnuti.pdf`) MÁ připravit kandidáta lhůty. Výsledek MUSÍ být jen předběžný a nepotvrditelný.
- [x] 5.4 „Nový návrh z ručního výběru“ MUSÍ otevřít ruční zadání kandidáta.
- [x] 5.5 Pokročilé → Lhůty: „Registr lhůt ze všech případů v paměti“ s upozorněním, že přehled nic nepočítá ani nezapisuje. Sekce „Nadcházející“ s počtem do 7 dnů (`domains/lehoty/lehoty-page.tsx`).
- [x] 5.6 Rust: `GET /workspace/:id/lawoss/deadlines/availability` MUSÍ vracet hlavičku `x-lawoss-served-by: rust` (trasa v `lawoss-server/src/lib.rs`, WP 2.3). Ověřit curlem během videa.

## 6. Úkoly

- [x] 6.1 Video `07-ukol-zalozeni`: Pokročilé → klient → Úkoly → „+ Nová úloha“ (hlavička) i „Nová úloha“ (prázdný stav). Obě MUSÍ otevřít dialog (`tasks-pane.tsx` `setCreating(true)`).
- [x] 6.2 Dialog: Název (povinný), Popis, Termín, Priorita (výchozí Vysoká = 2), Propojit záznamy, Štítky. „Vytvořit“ MUSÍ být neaktivní bez názvu (`new-task-dialog.tsx` `if (!title.trim())`).
- [x] 6.3 Termín z klávesnice: Tab z Popisu a čísla `21012027` MUSÍ dát 21.01.2027 (oprava `efc657ec7`, PR #886). Termín myší přes kalendářík MUSÍ fungovat také.
- [ ] 6.4 Priorita: menu MUSÍ jít vybrat i klávesou (`pickByKey`, `priorityForKey`).
- [x] 6.5 „Zrušit“ i X MUSÍ zavřít dialog bez uložení. Nové otevření MUSÍ začít prázdné (dialog se znovu připojuje, stav je lokální).
- [x] 6.6 Po „Vytvořit“ MUSÍ být úkol v seznamu „Otevřené“ se zdrojem „Vytvořeno v LAWOSS“, „Nepřidělené“ a termínem. Vpravo se MUSÍ otevřít detail.
- [x] 6.7 Video `08-ukol-detail`: v detailu změnit stav, termín, prioritu, název a popis. Cmd+Enter MUSÍ uložit inline úpravu (`saveInlineOnCommandEnter`). Historie obsahuje jen poznámky členů a agentů (`notes`), změny polí se do ní podle kódu nezapisují; ověřit přidání poznámky.
- [x] 6.8 Filtr „Vše“, řazení a šipky nahoru/dolů v seznamu (`task-list.tsx` ArrowUp/ArrowDown).
- [x] 6.9 Smazání (ikona koše) MUSÍ přesunout úkol do koše, odkud MUSÍ jít obnovit (`props.trash`). Testovat jen na dočasném úkolu „TEST smazat“.
- [x] 6.10 „Propojit existující úkol“ (ikona řetězu) MUSÍ otevřít `LinkProjectTaskDialog`.
- [x] 6.11 Kalendář: úkol s termínem MUSÍ být v `GET /calendar/export` jako `VEVENT` s `DTSTART;VALUE=DATE` a v `/calendar/occurrences`, obojí s `x-lawoss-served-by: rust`.
- [x] 6.12 Hledání ⌘K „TEST“ MUSÍ najít úkol v kategorii Úkoly.

## 7. Klient: přehled, případy a nový klient

- [x] 7.1 Video `09-klient-prehled`: Přehled klienta s tlačítky Nový chat, Přidat poznámku a Nová úloha, Detaily klienta (pole „Zadejte obsah“), Naplánované úkoly a Složka klienta (cesta, počty Dokumenty/Přečtené/Částečně/Bez čitelného textu, „Obnovit z disku“).
- [x] 7.2 Upravit pole detailu (např. Číslo spisu = `TEST-001`) MUSÍ uložit a přetrvat obnovení stránky.
- [ ] 7.3 „Navrhnout případy pomocí AI“ MÁ vyžadovat poskytovatele AI. Bez něj MUSÍ přijít srozumitelná chyba (`domains/ai/public-ai-error.ts`), ne pád.
- [x] 7.4 Případy: rozbalení šipkou MUSÍ ukázat seznam (např. „Osobní“). Klik MUSÍ otevřít stránku případu (`lite/pages/matter-page.tsx`).
- [x] 7.5 Video `10-novy-klient`: „Přidat klienta“ (+) MUSÍ spustit výběr složky a registraci klienta (`onboarding/register-clients.ts`). Použít testovací složku `TEST klient`.
- [x] 7.6 Nový případ (`domains/novy-spis/novy-spis-page.tsx`) MUSÍ založit spis pod klientem. Název začíná `TEST`.
- [x] 7.7 Přejmenování a připnutí klienta z kontextového menu.
- [x] 7.8 „Připojené složky“ MUSÍ otevřít Přehled klienta se zvýrazněnou sekcí složky. To je záměr (`ClientLinkedFoldersNavItem` → `home`), ne chyba.

## 8. Dokumenty, soubory a třídění

- [x] 8.1 Video `11-soubory`: Soubory ukazují strom složky klienta (00_K_zarazeni, 01_Podklady…), „Přidat soubory“, výběr, zpracování dokumentů („Připravit tuto složku“, „Obnovit stav“) a hledání v souborech.
- [ ] 8.2 Otevření PDF MUSÍ ukázat náhled. U PDF bez textové vrstvy MÁ nabídnout OCR (`reviews/ocr-download-hint.tsx`, `settings/ocr-opt-in-section.tsx`).
- [x] 8.3 Lite → Dokumenty MUSÍ ukázat dokumenty klienta.
- [ ] 8.4 Video `12-trideni`: Čeká na vás → k zařazení (`roztriedenie/triage-page.tsx`). Zařadit jeden TEST dokument do případu MUSÍ ho přesunout a snížit počet „k zařazení“.
- [ ] 8.5 Drag & drop souboru na Soubory (`ProjectFileDropTarget`) MUSÍ soubor přidat.

## 9. Tabelární přehled (reviews)

- [x] 9.1 Video `13-tabelarni`: stránka „Zeptejte se jednou. Zkontrolujte každý dokument.“ s tlačítky Přidat soubory, Knihovna zadání a Nová kontrola.
- [ ] 9.2 „Nová kontrola“ s 2 TEST dokumenty a jednou otázkou MÁ vytvořit tabulku. Bez poskytovatele AI MUSÍ ukázat srozumitelnou chybu.
- [x] 9.3 „Knihovna zadání“ MUSÍ otevřít seznam šablon otázek.

## 10. Pošta datových schránek

- [x] 10.1 Video `14-ds`: bez připojené schránky MUSÍ stránka ukázat „Není připojena žádná datová schránka…“ a tlačítko „Připojit datovou schránku“, které MUSÍ vést do Nastavení → Integrace → Datové schránky (`integrations/data-box-mail-page.tsx`, `datove-schranky-card.tsx`).
- [ ] 10.2 S připojenou testovací schránkou MÁ ukázat přijaté a odeslané zprávy, náhled (`data-box-preview.tsx`) a párování s případem (`data-box-matcher.ts`).
- [ ] 10.3 Koncept zprávy (`data-box-composer.tsx`, `data-box-drafts.ts`) MUSÍ jít uložit a smazat. Odeslat NESMÍ bez výslovného schválení uživatele. Ve videu neodesílat.
- [ ] 10.4 Klávesové zkratky pošty (`onShortcut`) a Escape pro zavření composeru.

## 11. Komentáře k paragrafu

- [x] 11.1 Video `15-komentare`: „Komentář k paragrafu za pár vteřin“, přepínač jurisdikce CZ/SK, ČR, SR, EU, Vše, pole hledání (zákon, číslo, zkratka) a novinky od poslední návštěvy (`domains/commentary`).
- [ ] 11.2 Hledání „89/2012 § 2910“ MUSÍ najít předpis. Otevřený komentář MUSÍ jít přečíst a poslat do chatu.
- [x] 11.3 „Označit jako viděné“ MUSÍ vynulovat počítadlo v menu (128 → 0).
- [ ] 11.4 Přepínač „Předpisy / V textu komentářů“ a klávesy podle `use-commentary.ts`: „/“ fokus do hledání (mimo input), ←/→ předchozí/další ustanovení v detailu. Šipky ↑/↓ ve výsledcích kód neobsluhuje.

## 12. Chat a agent

- [ ] 12.1 Video `16-chat`: Nový chat u klienta. Bez poskytovatele MUSÍ karta „Připojit poskytovatele modelu“ vést do Nastavení → Poskytovatelé AI.
- [ ] 12.2 S poskytovatelem MÁ dotaz „TEST: shrň dokumenty klienta“ vrátit odpověď se streamováním. Výběr modelu MUSÍ jít otevřít (`session.model_picker.open`).
- [ ] 12.3 Oprávnění: „Ptát se před úpravou souborů“ a „Ptát se před spuštěním příkazů“ MUSÍ vyvolat schvalovací dialog před akcí. YOLO vypnuto = ptát se (`domains/yolo`).
- [ ] 12.4 Chaty klienta: seznam, přejmenování, připnutí, archivace a skupiny (`session.rename/pin/archive/group.*`).
- [ ] 12.5 Přílohy přes „+“ a Soubory v composeru. Diktování MÁ fungovat, je-li mikrofon povolen (`use-composer-dictation.ts`).
- [ ] 12.6 Nástroje agenta ze skrytých ploch MUSÍ být blokované serverem (`apps/server/src/lawoss/hidden-upstream-tools.ts`).

## 13. Paměť

- [x] 13.1 Video `17-pamet`: stránka Paměť (`lite/pages/memory-page.tsx`) se záznamy případů, lhůt a poznámek.
- [x] 13.2 „Přidat poznámku“ z přehledu klienta (Pokročilé) vytvoří dokument `Notes/<název>-<id>.md` ve složce klienta a otevře ho v editoru. Paměť (jen ke čtení) ukazuje pouze asistentem navržené a schválené záznamy, poznámka do ní podle kódu nepřibývá.

## 14. Hledání ⌘K

- [x] 14.1 Video `18-hledani`: ⌘K i ikona lupy MUSÍ otevřít paletu. Filtry Vše, Chaty, Klienti, Úkoly a Místní soubory a filtr klienta.
- [x] 14.2 „TEST“ MUSÍ najít úkoly, dokumenty a klienta. Enter MUSÍ otevřít výsledek a šipky MUSÍ posouvat výběr. Escape MUSÍ zavřít.
- [x] 14.3 Fulltext v souborech MUSÍ zvýraznit hledaný výraz ve výňatku.

## 15. Nastavení

Pro každou záložku jedno krátké video `19-nastaveni-<zalozka>`, s otevřením a jednou vratnou změnou:
- [x] 15.1 Přehled „Vše je připraveno“ (AI model, Rejstříky N/N, Advokát, Úkoly agenta) (`settings/overview.tsx`).
- [x] 15.2 Poskytovatelé AI: seznam, přidání klíče (jen zobrazit formulář) a čtení skenů (OCR opt-in).
- [x] 15.3 Integrace: Datové schránky, slovensko.sk, Autogram, Chevron7, rozšíření Chrome, Office, MCP (export konfigurace), zdroje. Každá karta MUSÍ ukázat stav (`domains/integrations/*-card.tsx`).
- [x] 15.4 Skills: seznam, detail a import. Skryté skills podle 3.6.
- [x] 15.5 Kancelář a styl: jméno advokáta (zdroj pozdravu v 4.1), profil kanceláře a pokyny. Změna MUSÍ se projevit na Dnes.
- [x] 15.6 Doplňky Office: průvodce přístupem (`office/office-access-guide.tsx`).
- [x] 15.7 Tabelární přehled (nastavení) a Přístup ke složkám: seznam autorizovaných složek.
- [x] 15.8 Oprávnění nástrojů: YOLO, Sandbox (Vypnuto/Zapnuto), „Zkontrolovat znovu“, pravidla pro jednotlivé nástroje (Povolit, Nejprve se zeptat, Nikdy nepovolit).
- [ ] 15.9 Tajné údaje: hodnoty NESMÍ být vidět v otevřené podobě.
- [x] 15.10 Soukromí: skrytí okna při sdílení obrazovky (`setContentProtection`). Při zapnutí MUSÍ být okno v záznamu černé, proto testovat na konci.
- [x] 15.11 Jazyk: přepnutí čeština → slovenčina → čeština MUSÍ přeložit rozhraní (`i18n/locales/cs.ts`, `sk.ts`).
- [x] 15.12 Zobrazení, Oznámení, Aktualizace (kanál alpha-rust) a Obnova.
- [ ] 15.13 Marketplace/Rozšíření: katalog, nainstalované a aktualizace (`domains/marketplace`).
- [ ] 15.14 Experimenty (`experimenty-page.tsx`), pokud jsou v menu.

## 16. Nahlášení chyby a podpora

- [ ] 16.1 Video `20-nahlasit`: „Nahlásit chybu nebo nápad“ MUSÍ otevřít formulář (`electron/lawoss-alpha-feedback`, `support-ticket`). Vyplnit „TEST“ a NEODESLAT bez schválení.

## 17. Rust front a parita API (souběžně s videi)

- [ ] 17.1 `GET /lawoss/rust/health` MUSÍ vrátit 200.
- [ ] 17.2 `GET /workspace/:id/calendar`, `/calendar/rules`, `/calendar/occurrences`, `/calendar/export` a `/lawoss/deadlines/availability` MUSÍ mít `x-lawoss-served-by: rust` a byte shodu s Node (`lawoss/rust/parity/calendar-rules-route.sh`).
- [ ] 17.3 `POST /workspace/:id/calendar` přes Rust front MUSÍ projít do Node (200, ne 405) (`method_not_allowed_fallback`). `OPTIONS` na nativních cestách MUSÍ vrátit 204.
- [ ] 17.4 `HEAD` na nativní cestu MUSÍ jít do Node (`native_get`).
- [ ] 17.5 Opakování událostí: 5 TEST událostí (RRULE, časové zóny, přechod na letní čas) MUSÍ mít v `/occurrences` stejné výskyty jako Node (fixture `lawoss/rust/parity/fixtures-test-app-calendar.ics`).
- [ ] 17.6 Limit expanze: nekonečné pravidlo MUSÍ skončit nejvýš po 10^6 iteracích (Rust guard, PR #884) a nesmí zaseknout aplikaci.

## 18. Odolnost a regrese

- [ ] 18.1 Restart aplikace uprostřed práce: data (úkoly, poznámky, režim, jazyk) MUSÍ přetrvat.
- [ ] 18.2 Ukončení Rust serveru (`kill`) MUSÍ přepnout front na Node bez ztráty funkce (`lawoss-rust-variant.mjs`: „front exited, falling back to Node“). Video `21-rust-fallback`.
- [ ] 18.3 Offline (vypnutá Wi-Fi): lokální funkce (Dnes, Úkoly, Soubory) MUSÍ fungovat a síťové (Komentáře, registry, AI) MUSÍ ukázat chybu bez pádu.
- [ ] 18.4 Přiblížení Cmd+plus, Cmd+minus a Cmd+0 MUSÍ měnit velikost písma a přetrvat restart; totéž z nabídky Zobrazení → Zvětšit/Zmenšit (`shell/font-zoom.ts`, `NATIVE_MENU_ZOOM_EVENT`).
- [ ] 18.5 Tlačítka Zpět/Vpřed a „Otevřít jako kartu“ MUSÍ fungovat na stránkách klienta.
- [ ] 18.6 Skrytí a zobrazení postranního panelu.

## 19. Po testech

- [ ] 19.1 Výsledky do `progress.txt` (datum, video, výsledek, nálezy).
- [ ] 19.2 Nálezy s příčinou v kódu řešit samostatným PR do `dev` s revizí MČ (ADR 0011).
- [ ] 19.3 Po pushi do `rust/test-app` zrušit automatický běh `alpha-rust-macos.yml`.
- [ ] 19.4 Vypnout oprávnění `sshd-keygen-wrapper`, pokud ho uživatel nechce nechat zapnuté.

## 20. Tabulka výsledků

| Bod | Video | Výsledek (OK / CHYBA / PROSTŘEDÍ / SKRYTO) | Poznámka |
|---|---|---|---|
| 4.6–4.8 | 03-kalendar-mesic | OK | 2. 1. 2027, úkol TEST 20. 1. viditelný |
| 6.1–6.6 | 02-ukol-TEST-zalozeni | OK | 2. 1. 2027 |
| 6.3 | 10-oprava-datum-klavesnici | OK po opravě | PR #886 |
| 4.10 | 03-kalendar-mesic | SKRYTO | čeká na MČ |
| 1.1 | s1-01-start | OK | `open` → načítací obrazovka „Připravuje pracovní prostor“ → Domov; spuštění binárky z CLI nechá okno na pozadí (macOS, ne chyba) |
| 1.2 | – | OK | lawoss-server běží, /lawoss/rust/health 200 |
| 1.3 | s1-03-alfa-lista | OK | po „Rozumím“ lišta zmizí i po navigaci |
| 1.4 | s1-01-start | OK | „Připravuje se…“ → „Připojeno MCP: 9“ |
| 1.5 | – | OK | --remote-debugging-port=9333: port zavřený |
| 1.6 | – | OK | 0.0.7, app.lawoss.desktop.rust |
| 2.1–2.2 | s2-01-rezimy | OK | položky přesně podle kódu |
| 2.3 | s1-01-start | OK | režim Pokročilé přetrval restart |
| 3.1, 3.2, 3.4, 3.5 | s3-01-skryte | OK | skryté položky ani záložky nastavení nejsou |
| 3.3 | – | OK (test) | tests/lawoss-hidden-upstream-surfaces.test.tsx 10/10; v UI nelze zadat adresu |
| 7.x | s1-03-alfa-lista | POZOROVÁNÍ | po restartu „Připojené složky“ ukazuje „+“ místo počtu 1, prověřit v oddílu 7 |
| 4.1–4.4 | s4-01-dnes-prehled | OK | karty, Registry 9/9, pás 14 dní s tlumenými víkendy, Co hoří, Čeká na vás (4/0/0/1), Pokračovat, Otevřené úkoly: 2 |
| 4.5 | s4-02-dnes-odkazy | OK | Tento týden → /lehoty, Čeká na vás → /lehoty, Registry → settings/extensions/mcp, k zařazení → /na-zaradenie, po termínu → /lehoty, k zavedení → /welcome?continue=folder (průvodce, nepotvrzeno) |
| 4.6–4.7 | s4-03-dnes-mesic, s4-04 | OK | Měsíc, filtry Vše/Lhůty/Pracovní, únor + tlačítko Dnes zpět na leden |
| 4.8 | s4-03 | ČÁSTEČNĚ | úkoly 20. a 21. 1. v buňkách; „+N“ nad 3 událostmi neověřeno (chybí 4 události v jednom dni) |
| 4.9 | s4-04, s4-05 | OK | klik na den → agenda dne; klik na položku agendy → detail úkolu (/tasks); klik na štítek v buňce jen vybere den |
| 4.10 | s4-03 | SKRYTO | položky kalendáře prostoru v Měsíci nejsou (čeká na MČ) |
| 4.11 | s4-06-dnes-navrh-chat | OK | návrh předvyplní chat na /home, neodešle |
| 0.x | – | POUČENÍ | titulek okna se u /welcome nemění; trasu ověřovat přes UI control `/snapshot` (`route`); po `route.back` čekat ≥5 s |
| 5.1 | s5-04-lhuty-lite, s5-05 | OK | Lite: Vše/Lhůty/Úkoly (Lhůty skryje 2 úkoly TEST), filtr Klient, malý kalendář s body 20. a 21. 1., počty 0 po termínu / 0 tento týden |
| 5.2 | s5-01, s5-02 | OK | varování „CZ/SK profily čekají na samostatné právní schválení… potvrzení a export jsou nedostupné“; profil rozbalen (§204, §57, §1–3, výjimky) |
| 5.3 | s5-02 | NEOVĚŘENO | „Připravit čtení“ je neaktivní, dokud není zadána cesta (rozhodnuti.pdf je jen placeholder, `disabled={!preparePath.trim()}`); chybí testovací dokument v případu |
| 5.4 | s5-03-lhuty-rucni | OK | ruční návrh: výběr rozhodnutí a dokladu doručení, okamžik s UTC offsetem, místní den, adresát, způsob, počet dnů, procesní situace; „Uložit kandidáta“ neaktivní bez dokumentu |
| 5.5 | s5-01-lhuty-pokrocile | OK | registr s upozorněním, že nic nepočítá ani nezapisuje; Nadcházející „0 · 0 do 7 dnů · 1 případ“ |
| 5.6 | curl | OK | GET …/lawoss/deadlines/availability → 200, `x-lawoss-served-by: rust`, enabled true, approvedProfiles [], cz-civil-appeal synthetic_only |
| 6.1 | s6-01-ukol-dialog | ČÁSTEČNĚ | „+ Nová úloha“ v hlavičce otevře dialog; tlačítko v prázdném stavu neověřeno (seznam není prázdný) |
| 6.2 | s6-01 | OK | pole Název, Popis, Termín, Priorita Vysoká, Propojit záznamy, Štítek; Vytvořit neaktivní bez názvu |
| 6.3 | s6-02-ukol-zrusit-vytvorit | OK | Tab z Popisu + 21012027 → 21.01.2027 (oprava PR #886); myš přes kalendářík ověřena ve videu 10 |
| 6.4 | s6-03, s6-04-ukol-detail | ČÁSTEČNĚ | v detailu menu priority + klávesa „1“ → Naléhavá; v dialogu se menu po kliknutí neotevřelo (pravděpodobně artefakt rychlého kliku, zopakovat) |
| 6.5 | s6-02 | OK | Zrušit zavře dialog, rozepsaný název se neuložil, nové otevření je prázdné |
| 6.6 | s6-03 | OK | „TEST smazat“ v Otevřené, Vytvořeno v LAWOSS · Nepřidělené · 21. 1., detail vpravo |
| 6.7 | s6-05-ukol-upravy | OK | stav → Rozpracované (přesun do skupiny), název přes Cmd+Enter, poznámka v Historii „Vy · 2. 1. 2027 13:30“; plán opraven (Historie = poznámky) |
| 6.8 | s6-06-ukol-seznam | OK | šipky ↓/↑ přesouvají výběr a detail; filtr Vše/Otevřené/Rozpracované/Hotové/Koš; řazení Vytvořeno/Aktualizováno/Termín/Priorita |
| 6.9 | s6-07-ukol-kos, s6-09, s6-10 | OK | koš → toast „Přesunuto do koše“, Koš „Smazáno 2. 1. 2027“, Obnovit vrátí úkol (3 úlohy) |
| 6.10 | s6-06 | OK | ikona řetězu otevře „Propojit existující úkol“ (žádné nepropojené) |
| 6.11 | curl | OK | /calendar/export i /calendar/occurrences 200 + `x-lawoss-served-by: rust`; VEVENT s DTSTART;VALUE=DATE:20270121. Poznámka: SEQUENCE zůstává 0 i po úpravách |
| 6.12 | s6-10 | OK | ⌘K „TEST“ najde 3 úkoly v kategorii Úkoly a soubor lawoss-test-odeslani.pdf |
| 7.1 | s7-01-klient-prehled | OK | Nový chat / Přidat poznámku / Nová úloha, Detaily klienta, Naplánované úkoly 0, Složka klienta (20 / 4 / 8 / 8, Obnovit z disku), Případy z obsahu složky, Přehled klienta (Osobní, Vstupy 4, Nejbližší termín) |
| 7.2 | s7-02, s7-03 | OK | Číslo spisu = TEST-001 přetrvá přechod Lhůty → Přehled (restart aplikace neověřen) |
| 7.3 | – | ČEKÁ | „Navrhnout případy pomocí AI“ netestováno – čeká na souhlas s použitím AI (Ollama) |
| 7.4 | s7-04, s7-05 | OK | šipka rozbalí „Osobní“, klik otevře /vec?vec=…Osobní (karty, Obsah spisu 20, chat s návrhy) |
| 7.5 | s7-07…s7-09 | OK | Přidat klienta → /welcome?continue=client, Vytvořit nového „TEST klient“, Náhled změn (struktura + paměť kanceláře), Potvrdit a provést |
| 7.6 | s7-10, s7-11 | OK | průvodce pokračuje „Nový případ“ → Spisy/2027-01 TEST případ vznikl na disku; otevře se Přehled nového klienta ws_6b4211d36d50 |
| 7.7 | s7-06, s7-12, s7-13 | OK | pin v hlavičce přidá/odebere „Připnutí klienti“; tužka přejmenuje na „TEST klient přejmenovaný“ (jen zobrazovaný název, složka zůstává). Kontextové menu (pravé tlačítko) neověřeno |
| 7.8 | s7-06 | OK | Připojené složky → /workspace/…/project (Přehled); zvýraznění sekce složky ve videu není patrné |
| 8.1 | s8-01-soubory, s8-02 | OK + NÁLEZ | strom 00_K_zarazeni…03_Navrhy, Přidat soubory, Připravit tuto složku / Obnovit stav, hledání „odeslani“ najde PDF, MD i doručenku. NÁLEZ: v panelu zpracování visí anglická surová chyba „Error: Select a configured OpenAI-compatible provider and model.“, i když je připojen model Ollama |
| 8.2 | s8-03-pdf-nahled | ČÁSTEČNĚ | PDF se otevře v Pracovním prostoru s náhledem a hlášením „V PDF nebyl nalezen elektronický podpis“; nabídka OCR u skenu neověřena (nevybrán PDF bez textové vrstvy) |
| 8.3 | s8-04-lite-dokumenty | OK | Lite → Dokumenty = Soubory klienta, zpracování sbalené do „Zpracování dokumentů pro asistenta“ |
| 8.4 | s8-05…s8-08 | NEOVĚŘENO + NÁLEZY | /na-zaradenie ukazuje 4 vstupy (IN-001…004), „Zařadit do případu“ jen otevře případ Osobní; karta Čeká na vás ukazuje seznam se štítky „ověřit“ (nejsou to tlačítka). Stránka třídění /roztriedenie (`TRIAGE_PATH`) nemá v UI odkaz (jen průvodce a návrh AI). NÁLEZ: slovenské texty v české UI („Obal: Súd / orgán“, „Prípad nemá pamäť“, „Ručný stav prípadu“), snímek s8-07-slovenske-texty.png |
| 8.5 | – | NEOVĚŘENO | drag & drop z Finderu nelze spolehlivě automatizovat; ověřit ručně |
| 8.x | s8-00-jmeno-zalomeni.png | NÁLEZ | při najetí myší na klienta v postranním panelu se jméno láme uprostřed slova („Vojtěc h Říha“) kvůli ikonám úpravy/menu |
| 9.1 | s9-01-tabelarni | OK | „Zeptejte se jednou. Zkontrolujte každý dokument.“, Přidat soubory, Knihovna zadání, Nová kontrola (hlavička i prázdný stav) |
| 9.2 | s9-03-nova-kontrola | ČÁSTEČNĚ | vznikla prázdná „TEST kontrola“ (Zpracováno 0 z 0 buněk, Spustit kontrolu neaktivní); dokumenty + otázka + běh neověřeny – čeká na souhlas s AI. NÁLEZ: prázdná kontrola hlásí „Tomuto filtru neodpovídají žádné dokumenty“ bez filtru |
| 9.3 | s9-02-knihovna-kontrola | OK + NÁLEZ | Knihovna zadání: Sady / Všechny výzvy, hledání, NDA review 15, Commercial agreement 15 …; NÁLEZ: obsah sad jen anglicky (názvy, otázky, klasifikace) |
| 10.1 | s10-01-ds, s10-02-ds-pripojit | OK | „Není připojena žádná datová schránka. Připojte ji v Nastavení › Integrace › Datové schránky.“ + „Připojit datovou schránku“ → /settings/extensions (Integrace, karta Datové schránky „Nepřipojeno · Připojit“) |
| 10.2–10.4 | – | BLOKOVÁNO | vyžaduje připojenou (testovací) datovou schránku; bez pokynu uživatele nepřipojuji |
| 10.x | s10-02-ceske-registry-duplicity.png | NÁLEZ | v Integrace › Nainstalováno je 8× stejný název „České registry“ – jednotlivé registry nejsou rozlišitelné |
| 11.1 | s11-01-komentare | OK + NÁLEZ | „Komentář k paragrafu za pár vteřin“, CZ/SK · ČR · SR · EU · Vše · Další, hledání, 2 117 komentářů, Novinky (Nové: 128), Označit jako viděné. NÁLEZ: část novinek má technické názvy („Komentar-PrirLecZdr-423-2001“); přepínač je „Předpisy / V textu komentářů“ (plán uvádí „Připnuté“) |
| 11.2 | s11-02, s11-03, s11-04 | ČÁSTEČNĚ + NÁLEZ | „89/2012 § 2910“ → Přímý skok „§ 2910 · OZ (89/2012) · Samostatný výklad“; klik otevře Komentar-OZ-89-2012 na § 1 (p=1), ne na § 2910; Rychlý skok „2910“ hlásí „V tomto komentáři jsme nenašli … ustanovení“ (staženo jen 1 dílo). NÁLEZ: rejstřík nabízí skok na ustanovení, které otevřený komentář neobsahuje. Poslání do chatu neověřeno |
| 11.3 | s11-05-oznacit-videne | OK | „Označit jako viděné“ → odznak 128 u Komentářů zmizel, místo novinek „Vaše knihovna“ (OZ staženo 764 §, TZ 458 §, Stáhnout připnuté (12)) |
| 11.4 | s11-06, s11-07, s11-08 | ČÁSTEČNĚ + NÁLEZ | „V textu komentářů“: „náhrada škody“ → 40 nálezů; → v detailu § 3006 → § 3007 OK; „/“ neověřeno. Plán opraven (↑/↓ kód neobsluhuje). NÁLEZ: výklad zobrazuje nevykreslený Markdown („**Klasická *negotiorum gestio utilis* …**“). Pozn.: OZ má staženo jen 764 § – proto § 2910 chybí |
| 12.1 | s12-01, s12-02 | ČÁSTEČNĚ | „Nový chat“ v postranním panelu otevře výběr klienta (TEST klient přejmenovaný, Vojtěch Říha, Přidat klienta) → chat u klienta. Karta „Připojit poskytovatele“ neověřena – Ollama je nastavena |
| 12.2 | s12-03, s12-05…s12-08 | ČÁSTEČNĚ | výběr modelu OK; s hranicemi AI zapnutými odeslání odmítnuto (záměr). Po dočasném vypnutí hranic (souhlas uživatele) u TEST klienta: Inkling 2 Mini 26b i Qwen3.8 64k → „Přemýšlím… Model už přes minutu nic neposlal“ + Navázat znovu, pak „Poskytovatel AI neodpovídá · Automatické opakování · pokus 2“; Zastavit → „Zastaveno“ OK. Přímý dotaz na Ollamu (/api/chat) také bez odpovědi do 120 s → úzké hrdlo je Ollama, ne LAWOSS. Hranice AI znovu zapnuty (nastavení je globální) |
| 12.3–12.6 | – | NEOVĚŘENO | vyžaduje odpovídající model (schvalovací dialogy nástrojů, chaty, přílohy, blokace skrytých nástrojů) |
| 12.x | s12-04-hranice-ai | NÁLEZ | sekce „Vyzkoušet AI na veřejném textu“ popisuje test v prázdné složce, ale v UI pro něj není tlačítko |
| 13.1 | s13-01-pamet | OK | /pamat „Co LAWOSS ví o vaší praxi“: Pravidla 0, Právní prameny 0, Klienti s pamětí 0, Ověřeno 0 %, tři vrstvy Kancelář/Klienti/Případy, „Paměť je zatím prázdná“ |
| 13.2 | s13-02…s13-05 | OK (plán opraven) | Lite přehled klienta tlačítko „Přidat poznámku“ nemá; v Pokročilém dialog „Přidat poznámku“ → editor „TEST poznámka“, Uloženo; soubor Klienti/TEST klient/Notes/TEST poznámka-bc815848.md; v Paměti se neobjeví (záměr) |
| 14.1 | s14-01, s14-03-lupa | OK | ⌘K i lupa (Pokročilé) otevřou paletu „Prohledávejte chaty, klienty, úkoly a soubory…“; filtry Vše/Chaty/Klienti/Úkoly/Místní soubory + „Všichni klienti“; v Lite místo lupy položka „Hledat ⌘K“ |
| 14.2 | s14-01, s14-02-enter-esc | OK | „TEST“ → 25 výsledků (klient, 3 úkoly, TEST poznámka.md, lawoss-test-odeslani.pdf…); filtr Úkoly → 3; ↓ posune výběr; Enter otevře „TEST Oprava: datum…“ na /tasks; Esc zavře |
| 14.3 | s14-01-vysledky.png | OK | výňatky zvýrazňují výraz („**Test**ovací text poznámky z video**test**u“) |
| 15.1 | s15-01, s15-prehled-rejstriky.png | OK + NÁLEZ | „Nastavení v přehledu 2/3“: AI model Ollama, Advokát Test testovací, Úkony agenta Podle pravidel; NÁLEZ: Rejstříky „Spouští se 0/9“ (v kontextu TEST klienta; dříve 9/9) a Integrace 0/9 |
| 15.2 | s15-01 | OK | Poskytovatelé AI: hranice AI (zapnuté), Ollama, OCR opt-in (vypnuto); formulář klíče neotevřen |
| 15.3 | s15-01 | OK + NÁLEZ | Integrace: karty Chevron7/Datové schránky/slovensko.sk/Komentáře/Google Workspace se stavem; detail „České registry · Připojování“. Po otevření Integrací se levé menu přepne na seznam integrací (zpět jen „Přehled integrací“). NÁLEZ: 8× stejný název „České registry“ |
| 15.4–15.8 | s15-02 | OK (jen zobrazení) | Skills (seznam + Importovat skill), Kancelář a styl (jméno „Test testovací“ = zdroj pozdravu na Dnes), Doplňky Office (Word/Excel/PowerPoint Nainstalovat), Tabelární přehled (výchozí režim, model, OCR), Přístup ke složkám (TEST klient, tool-output, Office), Oprávnění nástrojů (YOLO vypnuto, Sandbox Vypnuto/Zapnuto, pravidla) |
| 15.9 | s15-02 | NEOVĚŘENO | Tajné údaje prázdné – maskování hodnot nelze ověřit bez uloženého tajemství |
| 15.10 | – (záznam smazán) | OK + NÁLEZ | Soukromí › Skrýt LAWOSS: Nikdy / Během nahrávání (výchozí) / Vždy. „Vždy“ okno ze záznamu vyřadí (screencapture zachytí jen okna pod ním) – záznam smazán, protože zachytil jiná okna uživatele; vráceno na „Během nahrávání“. NÁLEZ: „Během nahrávání“ okno při nahrávání přes `screencapture -v` neskryje (všechna videa tohoto plánu okno obsahují) |
| 15.11 | s15-03, s15-04 | OK | čeština → slovenčina přeloží celé Nastavenia (Poskytovatelia AI, Súkromie, Aktualizácie…) → zpět čeština |
| 15.12 | s15-aktualizace.png | OK + NÁLEZY | Zobrazení (jazyk, šablony metadat), Oznámení (přepínače úloh a doručování), Aktualizace v0.0.7. NÁLEZ: kanál vydání „Stabilní“ místo alpha-rust a anglická chyba „No suitable published LAWOSS app release is available“; volba jazyka je zdvojená v Jazyk i Zobrazení |
| 15.13–15.14 | – | NEOVĚŘENO | Marketplace viděn jen v Integracích (oddíl 10); Experimenty v menu nejsou |
| 12.2b | Chat s modelem Ajax-9B (pewdsiepie, Qwen3.5 9B + adaptér LoRA) přes llama.cpp `llama-server --lora`, poskytovatel „Lokální model › llama.cpp“ | Částečně OK: odpověď česky, věcně 15 dnů, ale chybná citace § 107 o. s. ř. (správně § 204 odst. 1, ověřeno v e-Sbírce, znění od 1. 11. 2026) | s12-07, s12-08, s12-09 |
| 12.2c | Nález: požadavek agenta má cca 36–37 tis. tokenů; při kontextu 32 768 aplikace hlásí zavádějící „Model požadavek odmítl“ místo „překročen kontext“ (log: request exceeds the available context size) | Chyba UX | s12-08 |
| 12.2d | Nález: nově přidaný poskytovatel llama.cpp se nezobrazí v seznamu ani ve výběru modelu, dokud se aplikace nerestartuje | Chyba | s12-07 |
| 12.2e | Výkon na tomto Macu (32 GB): načtení kontextu 36 430 tokenů trvalo 430 s (85 tok/s), generování 6 tok/s; pro agenta LAWOSS je 9B model lokálně pomalý | Informace | – |
| … | | | |
