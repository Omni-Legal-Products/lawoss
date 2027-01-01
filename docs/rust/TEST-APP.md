# Testovací aplikace „LAWOSS Rust“

Samostatná aplikace z větve Rust portu pro ozkoušení funkčnosti a napojení Rust částí. Instaluje se vedle
ostré LAWOSS a nesdílí s ní data.

## Co je jinak než v LAWOSS

| | LAWOSS | LAWOSS Rust |
|---|---|---|
| Bundle ID (macOS) | `app.lawoss.desktop` | `app.lawoss.desktop.rust` |
| Data aplikace | `~/Library/Application Support/com.eigenweltlabs.legalwork` | `~/Library/Application Support/app.lawoss.desktop.rust` |
| Domov enginu, konfigurace OpenCode | skutečný `HOME` | `…/app.lawoss.desktop.rust/legalwork-dev-data` (izolace jako ve vývojovém režimu) |
| Složka projektů | `~/Documents/LegalWork/Projects` | `~/Documents/LAWOSS Rust/Projects` |
| Odkazy `legalwork://` | registruje | neregistruje |
| Aktualizace | ano | ne (lokální build `0.0.0`) |
| Lhůty (DE/EW/US i CZ/SK) | TypeScript | `LAWOSS_RUST_DEADLINES=shadow`: počítá TS, Rust běží souběžně, neshody se logují |
| HTTP vrstva | Node server | Rust front `Resources/rust/lawoss-server` před Node serverem; při jeho pádu se aplikace vrátí na Node |

CZ/SK lhůty: testovací aplikace zapíná `LAWOSS_DEADLINE_WORKFLOW=1` a `LAWOSS_DEADLINE_PREVIEW_UNAPPROVED=1`. Navržená (neschválená) pravidla dají jen **předběžné datum** s varováním; potvrzení a export lhůty zůstávají zablokované, dokud pravidla neschválí MČ (ADR 0011). Vypnutí: `LAWOSS_DEADLINE_PREVIEW_UNAPPROVED=0`.

Přepínače při spuštění z terminálu: `LAWOSS_RUST_FRONT=off` (bez Rust vrstvy), `LAWOSS_RUST_DEADLINES=rust|off`.

## Sestavení (macOS arm64, ad-hoc podpis)

```sh
source ~/.cargo/env
# package-runtime.mjs vyžaduje přesně Node v24.22.1
export PATH=/cesta/k/node-v24.22.1-darwin-arm64/bin:$PATH NODE_OPTIONS=--max-old-space-size=12288
# chráněný runtime sandboxu: artefakt CI `sandbox-runtime-darwin-arm64`, nebo kopie z nainstalované LAWOSS
cp -R /Applications/LAWOSS.app/Contents/Resources/agent-sandbox/. apps/server/resources/agent-sandbox/runtime/
node lawoss/rust/scripts/build-rust-app.mjs            # --skip-build: jen přebalit (změny v apps/desktop/electron)
ditto "apps/desktop/dist-electron/mac-arm64/LAWOSS Rust.app" "/Applications/LAWOSS Rust.app"
```

## Kontrola napojení

- `pgrep -fl Resources/rust/lawoss-server`: běží s `--desktop-stdio --upstream <node>`.
- `lsof -nP -iTCP:<front> -sTCP:ESTABLISHED`: připojuje se síťová služba okna; na `<node>` jen `lawoss-server` a engine.
- `~/Library/Logs/LAWOSS Rust/main.log`: `[lawoss-rust] front …`, případně `deadline mismatch` / `czsk mismatch`.

## Výsledek ověření 28. 12. 2026

- Start testem `packaged-startup-regression.mjs`: PASS (aplikace, rozhraní, engine, aktualizace vypnuté).
- Veškerý provoz okna jde přes Rust front; přímo na Node se připojuje jen front a engine (`LEGALWORK_SERVER_URL`).
- Stejné požadavky přes front a přímo na Node (text, raw, seznam prostorů, `../`, `.env`): 7/7 shodných odpovědí.
- Ostrá LAWOSS ani její data nebyly dotčeny.

Po ukončení procesu Rust se okno přepojilo na Node. Po restartu serveru znovu použilo Rust a obnovilo odběr událostí SSE. Ověření používá oddělený profil, testovací klíčenku a syntetická data.

## Ověření nativní trasy kalendáře 1. 1. 2027

- Sestavení z `rust/test-app` s předáním stavu hostitele Rust vrstvě (`configPath`, `runtimeDb`, `firmServices` v rámci `--desktop-stdio`).
- Node zapsal snímek registru `lawoss-rust-registry.json` vedle `server.json` aplikace (2 projekty).
- `GET /workspace/:id/calendar/rules` přes Rust vrstvu a přímo na Node: 24/24 shodných odpovědí (stav, tělo, typ obsahu), všech 24 vyřídil Rust (2 projekty + aliasy `rem_` + neznámé ID × token klienta, hostitele, žádný, chybný).

[Výsledky měření paměti, postup a omezení](benchmarks/2026-12-28.md)

## Sestavení v CI

Workflow `.github/workflows/alpha-rust-macos.yml` (runner `macos-15`):

- push do `rust/test-app`: sestavení, test startu, kontrola ID/verze/Rust vrstvy/podpisu, zip jako artefakt workflow (14 dní);
- push tagu `alpha-rust-v<verze>` (např. `alpha-rust-v0.0.1`): totéž a navíc GitHub prerelease se zipem a SHA-256.
  Nikdy se neoznačí jako „latest“ a nemění alfa kanály aktualizací LAWOSS.

Engine i chráněný runtime sandboxu staví stejné znovupoužitelné workflow jako alfa LAWOSS (`ci-opencode-derivative.yml`,
`sandbox-runtime.yml`), takže lokální kopie runtime není potřeba.
