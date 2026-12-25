# Lokálne overenie macOS ARM64

Povinné macOS kontroly PR (`legalwork-tests (macos-15)` a macOS časti Desktop Package Smoke) bežia len na izolovanom lokálnom Macu v jednorazovej macOS 15 VM. Na PR ich hostované runnery GitHubu nespúšťajú. Rozhodol o tom MČ 1. 12. 2026 po opakovaných výpadkoch hostovaného macOS runnera (PR 634 a 635).

Pri zrušenom macOS jobe otvor jeho detail a skontroluj pridelený runner, vykonané kroky a ich logy. Prázdny runner a žiadne kroky znamenajú, že produkt sa na tejto platforme netestoval. Ak sa niektorý krok spustil, najprv vyhodnoť jeho log.

## Príprava Macu

Použi Apple Silicon s Tart 2.42.0, Softnet 0.26.0 a prihláseným GitHub CLI s právom spravovať vyhradenú skupinu runnerov. Formuly Tart a Softnet sú v tape `openai/tools` (nie `cirruslabs/cli`). Softnet z Homebrew samotný nestačí — skript `one-job.py` vyžaduje privilegovaný pomocník. Z overenej kópie tohto postupu vykonaj jednorazovú inštaláciu sieťového pomocníka. Inštalátor skontroluje SHA-256 pred nastavením oprávnení. Heslo správcu zostáva na počítači.

```sh
brew tap openai/tools
brew trust openai/tools
HOMEBREW_NO_AUTO_UPDATE=1 brew install openai/tools/tart
# Softnet 0.26.0 príde cez openai/tools spolu s Tart 2.42.0
sudo /bin/sh scripts/ci/local-mac/install-softnet.sh
tart pull ghcr.io/cirruslabs/macos-sequoia-base@sha256:8386ef670c04b38e57bd0e97fe2cde6bc0598e1bcfba0212ecba1814e659a6b1
```

Skupina organizácie `lawoss-macos-isolated` povoľuje len repozitár LAWOSS a konkrétne skontrolované workflow súbory. V zozname povolených workflow použi úplný názov `Omni-Legal-Products/lawoss/.github/workflows/<súbor>@<presná revízia workflow>`. Pre opakovane volané workflow rozhoduje súbor, v ktorom je priamo definovaný job. Schválenie zdrojového kódu aj definície jobu skontroluj pred vytvorením runnera. Pri zmene definície treba preveriť novú revíziu. Predvolené oprávnenia ostatných runnerov spravuj samostatne.

Po každej zmene povolených workflow načítaj späť **obe** nastavenia skupiny. GitHub pri úprave skupiny môže vyprázdniť výber repozitárov. Prvý príkaz má ukázať schválené revízie, druhý jediný repozitár `Omni-Legal-Products/lawoss`.

```sh
gh api "orgs/Omni-Legal-Products/actions/runner-groups/$GROUP_ID" --jq '{visibility,restricted_to_workflows,selected_workflows}'
gh api "orgs/Omni-Legal-Products/actions/runner-groups/$GROUP_ID/repositories" --jq '{total_count,selected:[.repositories[].full_name]}'
```

## Prvá skúška

Po zaradení workflow do predvolenej vetvy spusti ručný workflow `macos-local-probe.yml` so vstupom `revision` nastaveným na celú skontrolovanú SHA. Pre prvú skúšku pred zlúčením môže existujúci ručný workflow na samostatnej vetve zavolať tú istú definíciu cez `uses` s jej presnou SHA. V oboch prípadoch porovnaj definíciu a referenciu na GitHube. V schválenej lokálnej kópii spusti:

```sh
gh api "repos/Omni-Legal-Products/lawoss/actions/runs/$RUN_ID/jobs" --jq '.jobs[] | {id,name,status,labels}'
python3 scripts/ci/local-mac/one-job.py "$JOB_ID" "$REVIEWED_SHA"
```

Skript pre jeden čakajúci job vytvorí čistý klon macOS 15, skontroluje architektúru a izoláciu, overí hash runnera a vyžiada jednorazovú registráciu. GitHub CLI zostáva na hostiteľovi. Skript po ukončení odstráni VM a uvoľní registráciu. Pri výpadku napájania skontroluj `tart list` a zoznam runnerov skupiny. Odstráň iba klon a registráciu identifikovanú číslom ukončeného jobu.

## Povinné kontroly PR

### Ako sa kontroly delia

| Udalosť | Hostované runnery | Izolovaný Mac |
|---|---|---|
| `pull_request` z vetvy LAWOSS do `dev` | `legalwork-tests (ubuntu-latest)`, `Package and launch` pre Linux a Windows, ostatné kontroly PR | nič |
| `push`, ktorý vytvorí `ci/local-macos/pr-<číslo>/<SHA>` | Linuxové unit testy a príprava enginu, od ktorých macOS joby závisia | `legalwork-tests (macos-15)`, `sandbox-runtime / runtime (macos-15, …)`, `Package and launch (macos-15)`, `RAM budget 2 GB (macos-15)`, voliteľne `Native ISIR (macos-15, nepovinné)` |
| `pull_request` z forku | to isté ako pri PR z LAWOSS | nič, nikdy |

Na PR sa macOS z matice vynecháva, nie preskakuje. Preskočený maticový job by povinnú kontrolu splnil bez testu. Zamknutá vetva naopak vytvorí iba macOS mená, takže žiadne povinné meno nevznikne na tej istej SHA dvakrát. Smerovanie na izolovaný Mac určuje len táto vetva (`push`, `created`, repozitár LAWOSS a SHA na konci mena vetvy). Repozitárová premenná sa nepoužíva.

Job „macOS kontroly spustí operátor na izolovanom Macu“ v PR behu nič nespúšťa. V súhrne uvádza presný príkaz pre aktuálnu hlavu. Kým operátor kontroly nespustí, GitHub ukazuje `legalwork-tests (macos-15)` ako očakávanú kontrolu. Na GitHube nečaká žiadny job, takže nič nevyprší ani sa samo nezruší.

### macOS gate a rýchly pruh (od 10. 12. 2026)

Povinná macOS kontrola PR je `macOS gate` (ruleset na `dev` ju má namiesto `legalwork-tests (macos-15)`; kým ho správca neprepne, platí predchádzajúce meno). Rozhodol o tom MČ 10. 12. 2026: Mac Studio sa cez pracovný deň používa len výnimočne.

- PR z repozitára LAWOSS, ktorého zmeny macOS neovplyvňujú (`macos=false` v `scripts/ci/change-scope.mjs`), dostane `macOS gate` hneď z behu PR. Na Mac nečaká. Takéto zmeny overí na macOS nočný beh nad `dev`.
- PR s macOS zmenou (desktop, balenie, sandbox, engine, závislosti, macOS workflowy, cesty s macOS, procesmi či súborovým systémom v názve, neznáme korene) dostane `macOS gate` až z behu zamknutej vetvy po úspešnom `legalwork-tests (macos-15)`. Job v behu PR sa vtedy volá „macOS gate čaká na izolovaný Mac“ a povinnú kontrolu nesplní.
- PR z forku `macOS gate` nedostane nikdy.

Cez deň spúšťaj rýchly pruh `serve-pr.py --fast`: obslúži len runtime a tests (spolu okolo 20 minút) a beh balenia s nepovinnými macOS jobmi `Package and launch (macos-15)` a `RAM budget 2 GB (macos-15)` zruší. Tie overí nočný beh. Bez `--fast` obslúži skript všetky štyri joby ako doteraz.

### Nočný beh nad dev

Plnú macOS kontrolu hlavy `dev` a čakajúcu macOS alfu obslúži `scripts/ci/local-mac/nightly.sh`. Skript:

1. posunie skontrolovanú kópiu `dev` rýchlym posunom na `origin/dev` (iná vetva alebo lokálne zmeny ho zastavia),
2. ak hlava `dev` ešte nebola v noci overená, spustí `serve-pr.py --nightly 0 <SHA>`: vetva `ci/local-macos/pr-0/<SHA>`, všetky štyri macOS joby; hostiteľ namiesto PR overí, že commit už je v `dev`,
3. obslúži každý dispatch `alpha-macos-aarch64.yml` s `isolated_macos=true`, ktorý operátor spustil z tej istej hlavy `dev` a ešte čaká na runner (`serve-alpha.py`).

Výsledok je v behoch vetvy `ci/local-macos/pr-0/<SHA>` a v rannom CI súhrne o 8:00. Neúspešná noc sa neopakuje pre tú istú SHA. Opravu rieš bežným PR.

Plánovanie cez launchd (cesty uprav pre svoj účet, nič z toho nepatrí do gitu):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>sk.lawoss.ci.nightly</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>/Users/OPERATOR/lawoss-dev/scripts/ci/local-mac/nightly.sh</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>1</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>/Users/OPERATOR/Library/Logs/lawoss-nightly.log</string>
  <key>StandardErrorPath</key><string>/Users/OPERATOR/Library/Logs/lawoss-nightly.log</string>
</dict></plist>
```

Ulož ho ako `~/Library/LaunchAgents/sk.lawoss.ci.nightly.plist` a načítaj `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/sk.lawoss.ci.nightly.plist`. Agent beží len pri prihlásenom používateľovi; zmeškaný čas spánku launchd dobehne po prebudení. Ak cez deň beží `serve-pr.py`, nočný beh na zámku skončí a skúsi to ďalšiu noc.

### Bežný postup

1. Skontroluj hlavu PR vrátane zmien workflow. PR musí byť z repozitára LAWOSS do `dev` a jeho vetva musí obsahovať aktuálny `dev` (inak najprv zlúč `dev` a skontroluj novú hlavu).
2. V schválenej kópii `dev` (nie vo vetve kandidáta) spusti:

   ```sh
   python3 scripts/ci/local-mac/serve-pr.py "$PR" "$REVIEWED_SHA"
   ```

   Skript odmietne PR z forku, inú hlavu, vetvu bez aktuálneho `dev` a už existujúcu technickú vetvu. Ak hlava mení `.github/` alebo `scripts/ci/local-mac/`, pokračuje až s `--workflows-reviewed`, lebo práve tieto súbory určujú, čo pobeží vo VM.
3. Skript potom sám, z účtu operátora:
   - vytvorí vetvu `ci/local-macos/pr-<číslo>/<SHA>`, zamkne ju (`lock_branch`, `enforce_admins`, bez mazania a force push) a overí ju rovnakou kontrolou ako `one-job.py --check-branch`,
   - pridá do skupiny `lawoss-macos-isolated` tri položky `ci-tests.yml`, `ci-desktop-packaging.yml` a `sandbox-runtime.yml` na `@refs/heads/<vetva>`, zachová ostatné položky a načíta späť obe nastavenia skupiny (ak GitHub vyprázdni výber repozitárov, vráti tam len LAWOSS),
   - obslúži macOS joby postupne v poradí runtime, tests, package, RAM, každý v novom klone VM cez `one-job.py`,
   - beh, v ktorom ostali len macOS joby, ktoré nikto neobslúži (napríklad ISIR bez `--isir` alebo job, ktorý VM neprevzala), zruší, aby PR nevisel,
   - na konci aj pri chybe alebo prerušení odstráni len svoje položky zo skupiny, načíta ju späť, odomkne a zmaže vetvu a do PR zapíše komentár s joby, runnermi a výsledkami (`--no-comment` ho vypne).
4. Over na PR `gh pr checks "$PR" --required --repo Omni-Legal-Products/lawoss`: aktuálnu hlavu, všetky povinné mená, ich výsledky a odkazy na joby. Výsledky ostávajú na SHA aj po zmazaní vetvy. Pri novej hlave PR spusti príkaz znova pre novú SHA.

Voliteľný `Native ISIR (macos-15, nepovinné)` obslúži skript len s `--isir`. Má `continue-on-error`.

### Keď Mac nie je dostupný

Povinná kontrola ostane očakávaná a PR sa nedá zlúčiť. Nevzniká zrušený ani visiaci job. Automatický návrat na hostovaný macOS runner neexistuje. Výnimku pre konkrétny PR (napríklad zlúčenie bez macOS kontroly) môže rozhodnúť len MČ a zapíše sa do PR.

Ak sa Mac vypne počas behu, skript nestihne upratať. Po návrate spusti:

```sh
python3 scripts/ci/local-mac/serve-pr.py --cleanup "$PR" "$REVIEWED_SHA"
```

Zruší nedokončené behy vetvy, odstráni jej položky zo skupiny, odomkne a zmaže vetvu a vypíše zostávajúce VM `lawoss-ci-*`. Skontroluj aj zoznam runnerov skupiny a odstráň iba registráciu s menom VM ukončeného jobu. Potom spusti bežný postup znova.

### Posun `dev` počas behu

`one-job.py` pred každým jobom znova overí, že hlava obsahuje aktuálny `dev`. Ak sa do `dev` počas behu niečo zlúči, ďalšie macOS joby skript odmietne, beh zruší a `legalwork-tests (macos-15)` ostane zrušená. Zlúč `dev` do vetvy PR a spusti príkaz pre novú hlavu. Ruleset `dev` nevyžaduje aktuálnosť vetvy, preto sa to pri súbežných PR stane. Či kontrolu uvoľniť, rozhoduje MČ (ADR 0023). Povinný je len job `tests` (pri PR 635 asi 13 minút).

### Ručná náhradná cesta

Ak `serve-pr.py` zlyhá pred obsluhou jobov, ten istý výsledok dá ručný postup, ktorý prešiel pri PR 635, len bez premennej:

1. Z vlastného účtu vytvor `ci/local-macos/pr-<číslo>/<SHA>` na skontrolovanej hlave (`gh api -X POST repos/Omni-Legal-Products/lawoss/git/refs -f ref=refs/heads/$BRANCH -f sha=$REVIEWED_SHA`).
2. Zamkni ju (`lock_branch`, `enforce_admins`, bez mazania a force push) a over `python3 scripts/ci/local-mac/one-job.py --check-branch "$BRANCH" "$REVIEWED_SHA"`.
3. Do skupiny pridaj tri položky `Omni-Legal-Products/lawoss/.github/workflows/{ci-tests,ci-desktop-packaging,sandbox-runtime}.yml@refs/heads/$BRANCH`. V tele PATCH pošli aj `name`, `visibility` a `allows_public_repositories` podľa aktuálneho stavu skupiny. Načítaj späť obe nastavenia.
4. Pre každý čakajúci macOS job spusti `python3 scripts/ci/local-mac/one-job.py "$JOB_ID" "$REVIEWED_SHA"`.
5. Odstráň len tieto položky zo skupiny, načítaj ju späť, potom odomkni a zmaž vetvu.

### PR z forku

Kód z forku sa na lokálnom Macu nespúšťa. PR job to oznámi menom „macOS kontroly sa pre tento PR lokálne nespúšťajú“ a povinná macOS kontrola ostane chýbať. Ak sa má zmena zlúčiť, správca po kontrole prenesie commity do vetvy v LAWOSS a otvorí z nej nový PR.

### Čo ostáva na hostovaných runneroch

- Push do `dev` a ručné behy (`workflow_dispatch`) zatiaľ spúšťajú macOS joby na hostovanom `macos-15`. Pri výpadku tam zlyhá len tip, nie PR. Či ich presunúť na Mac, rozhoduje MČ (ADR 0023).
- `ci-opencode-derivative.yml` pri prázdnej cache enginu kompiluje na hostovanom `macos-15`. Bežne použije pripravený engine na Ubuntu. Push beh vetvy `ci/local-macos/pr-N/<SHA>` nemá základ PR, preto pripravený engine hľadá v behoch `dev` s rovnakými vstupmi enginu. Ak PR vstupy enginu mení, prevezme artefakt `opencode-derivative-ci` z PR behu tej istej SHA, preto serve-pr spúšťaj až po dobehnutí `opencode-derivative / build` v PR behu. Na hostovaný `macos-15` ide, len keď ani ten artefakt neexistuje.
- Vydania (`release-macos-aarch64.yml`), alfa bez `isolated_macos` a podpisové skúšky ostávajú na hostovaných runneroch.

### Alfa na izolovanom Macu

Keď hostované macOS runnery nie sú k dispozícii, macOS joby alfy (`sandbox-runtime / runtime` pre `darwin-arm64` a `Build + Publish alpha`) obslúži izolovaný Mac. Rozhodol o tom MČ 9. 12. 2026. Ostatné joby alfy bežia na Ubuntu ako doteraz a vydanie ostáva koncept na GitHube.

1. Over, že `dev` je skontrolovaný a zelený, a poznač si jeho celú SHA.
2. Spusti workflow z `dev` so vstupom `isolated_macos=true` (ostatné vstupy ako pri bežnej alfe):

   ```sh
   gh api -X POST repos/Omni-Legal-Products/lawoss/actions/workflows/alpha-macos-aarch64.yml/dispatches \
     -f ref=dev -f 'inputs[base_version]=0.2.1' -F 'inputs[draft]=true' \
     -F 'inputs[allow_unsigned_internal]=true' -F 'inputs[isolated_macos]=true'
   ```

3. V schválenej kópii `dev` spusti pre ID behu a SHA:

   ```sh
   python3 scripts/ci/local-mac/serve-alpha.py "$RUN_ID" "$REVIEWED_SHA"
   ```

Skript prijme len beh `alpha-macos-aarch64.yml` spustený z `dev` tým istým operátorom, keď hlava `dev` je presne skontrolovaná SHA. Do skupiny `lawoss-macos-isolated` dočasne pridá `alpha-macos-aarch64.yml@refs/heads/dev`, `ci-opencode-derivative.yml@refs/heads/dev` a `sandbox-runtime.yml@refs/heads/dev` (len položky, ktoré tam ešte neboli), obslúži podpísaný engine, runtime a potom build, každý v novom klone VM cez `one-job.py`, a na konci pridané položky odstráni. Ak sa `dev` počas behu posunie, ďalší job odmietne. Build má limit 4 hodiny. Ak v hosťovi chýba GitHub CLI, job ho doinštaluje cez Homebrew, lebo ho potrebujú kroky vydania.

Token behu má v hosťovi právo `contents: write`, rovnako ako na hostovanom runneri, a vytvorí koncept vydania. Hostiteľské prihlasovacie údaje do VM nejdú. Bez notarizácie (`MACOS_NOTARIZE=false`) je alfa ad hoc podpísaná a do VM nejde ani podpisová identita.

#### Podpísaná a notarizovaná alfa

Pri `MACOS_NOTARIZE=true` spusti workflow s `draft=true`, `isolated_macos=true` a prázdnymi vstupmi `engine_reuse_*`. Engine sa vtedy vždy kompiluje a podpisuje nanovo, preto izolovaný Mac obslúži aj job `opencode-engine / build`.

Joby podpisu dostanú certifikát a notarizačný kľúč z prostredia GitHub `macos-signing`, ktoré povoľuje len vetvu `dev`. Certifikát sa importuje do dočasnej kľúčenky v jednorazovom hosťovi, ktorý po jobe zanikne. Do kľúčenky hostiteľa sa nesiaha. Kód, ktorý tam beží, je len skontrolovaná hlava `dev`; joby PR tieto secrets nedostanú.

### Bezpečnosť

- Hostiteľský skript spúšťaj len zo skontrolovanej kópie `dev`. Kód kandidáta beží iba v hosťovi.
- Spúšťa ho MČ alebo operátor s jeho súhlasom, vždy pre konkrétnu skontrolovanú SHA. Nepúšťaj ho v slučke ani démonom, ktorý by obsluhoval každý PR sám. Výnimkou je nočný beh nad `dev`.
- Stojace povolenie MČ (koordinačný ADR 0027, návrh): agent smie bez napísanej vety v relácii spustiť obsluhu len cez obalové skripty operátora na Macu:
  - `lawoss-serve-pr <PR> <SHA> [--fast] [--isir] [--no-comment]`,
  - `lawoss-serve-alpha <ID behu> <SHA>`,
  - `lawoss-ci-cleanup pr <PR> <SHA>` a `lawoss-ci-cleanup vms` (zastavené VM `lawoss-ci-*`).
  Skripty pracujú len v čistej skontrolovanej kópii `dev`, odmietnu PR z forku, starú SHA, súbežný beh, hlavu meniacu `.github/` alebo `scripts/ci/local-mac/` a prepínač `--workflows-reviewed`, a zapíšu začiatok a koniec do `~/Library/Logs/lawoss-agent-audit.log`. Vypína ich súbor `~/.config/lawoss/standing-authorization-off`. `--workflows-reviewed`, publikovanie konceptu vydania a zlúčenie do `dev` počas behu ostávajú na MČ.
- Vetvu `ci/local-macos/...` môže vytvoriť ktokoľvek s právom zápisu. Bez operátora však jej macOS joby nedostanú runner, lebo skupina nemá jej položky a `one-job.py` vyžaduje zamknutú vetvu, otvorený PR s rovnakou hlavou a účet, ktorý vetvu vytvoril.
- Klientske priečinky a hostiteľské prihlasovacie údaje do VM nepatria. Podpisová identita smie byť len v jobe podpísanej alfy z `dev`, z prostredia `macos-signing`. Nikdy nespúšťaj runner v hostiteľskom profile.

Pri práci s výsledkom uveď udalosť, URL jobu, pokus, runner a výsledok kontrol.

Pri spustení cez `tart exec` hosť používa neinteraktívny shell. Príprava aj štart runnera preto nastavujú systémovú cestu vrátane `/sbin` a `/usr/sbin`. Ak v logu chýba `mount` alebo `route`, skontroluj verziu hostiteľského skriptu. Registrácia runnera nasleduje až po kontrole zdieľaných diskov, podpisových identít a sieťovej izolácie.
