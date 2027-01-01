# LAWOSS → Rust: complete porting program

Companion to [`PLAN.md`](PLAN.md) (why and phases). This file lists **every** part of the code base,
where it goes, in which order, and how each step is proven correct. Regenerate the inventory after each upstream sync:

```sh
python3 lawoss/rust/scripts/inventory.py          # regenerate JSON and print the table
python3 lawoss/rust/scripts/inventory.py --check  # compare without writing
```

Decision: [ADR 0029](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/pull/184). Status in this repo (2026-12-27):
**accepted per VŘ, who reports MČ's positive decision; MČ's confirmation is not yet recorded in the ADR PR.**

## 1. Scope (desktop integration, 2026-12-28)

Source paths come from Git, including new non-ignored files. Build output is excluded.

| Phase | Domain | Target crate | Files | Lines | Test files | Routes | IPC | Strategy |
|---|---|---|---:|---:|---:|---:|---:|---|
| 1 | Datové schránky (ISDS) | lawoss-isds | 31 | 5,760 | 16 | 23 | 0 | SOAP client, parity on recorded fixtures |
| 1 | Core utilities, wiki text | lawoss-core | 43 | 5,681 | 34 | 0 | 0 | pure, property-tested |
| 1 | Approvals, audit, AI governance | lawoss-governance | 32 | 3,996 | 37 | 12 | 0 | hash-chained ledger; human gate |
| 1 | Calendar, deadlines, calculations | lawoss-deadlines, lawoss-calendar | 37 | 2,581 | 22 | 7 | 0 | pure logic first, store in phase 2 |
| 2 | HTTP server, routing, native API | lawoss-server (axum) | 84 | 21,188 | 42 | 547 | 0 | proxy fallback to Node until each group is native |
| 2 | Projects, files, storage, OKF | lawoss-store | 132 | 20,794 | 92 | 12 | 0 | same on-disk layout; atomic writes; notify |
| 2 | Data service | lawoss-data-service | 170 | 20,591 | 36 | 0 | 0 | axum service |
| 2 | Back office, time capture, firm data | lawoss-backoffice | 84 | 17,360 | 61 | 36 | 0 | schemas from zod JSON Schema |
| 2 | Providers, models, platform, research | lawoss-platform | 71 | 12,930 | 50 | 5 | 0 | HTTP clients (reqwest+rustls) |
| 2 | Views, reviews, scheduling, misc services | lawoss-services | 70 | 11,391 | 55 | 17 | 0 | port per route group |
| 2 | Sessions, assistant, events | lawoss-sessions | 63 | 8,793 | 50 | 1 | 0 | SSE relay; queue semantics tested e2e |
| 2 | Engine supervisor (opencode) | lawoss-engine | 69 | 8,487 | 87 | 0 | 0 | spawn/health/restart; config generation |
| 2 | Documents, OCR, PDF, Office | lawoss-documents | 54 | 8,207 | 40 | 4 | 0 | pdf/ocr via native libs; napi-rs if needed |
| 2 | Skills, plugins, marketplace | lawoss-skills | 44 | 8,092 | 32 | 7 | 0 | package format unchanged |
| 2 | Orchestrator CLI | lawoss-cli | 6 | 6,437 | 3 | 0 | 0 | clap + ratatui |
| 2 | MCP and connectors | lawoss-connectors | 40 | 5,054 | 33 | 0 | 0 | rmcp crate; OAuth |
| 2 | LAWOSS domain (other) | lawoss-domain | 21 | 1,401 | 24 | 0 | 0 | review individually |
| 2 | Server (unclassified) | lawoss-services | 12 | 979 | 56 | 0 | 0 | classify |
| 3 | Desktop shell (Electron main/preload) | lawoss-desktop (Tauri 2) | 112 | 20,939 | 115 | 0 | 61 | IPC → Tauri commands + window.* shim |
| 3 | Desktop audio capture | lawoss-audio (cpal) | 35 | 8,233 | 0 | 0 | 3 | native capture; ScreenCaptureKit on macOS |
| 3 | Desktop browser bridge | lawoss-desktop | 15 | 4,253 | 0 | 0 | 0 | Tauri plugin |
| 4 | Agent sandbox, browser automation | lawoss-sandbox | 34 | 3,282 | 30 | 0 | 0 | capability sandbox; separate ADR |
| — | UI (React, Word task pane) | — (stays TypeScript) | 1578 | 299,262 | 0 | 0 | 0 | keep; served by Tauri webview |
| — | Shared UI/types packages | — (stays TypeScript); types via ts-rs | 127 | 16,528 | 6 | 0 | 0 | generate TS types from Rust |
| — | Engine plugins (run inside opencode) | — (stays TypeScript) | 101 | 13,031 | 89 | 0 | 0 | keep; opencode plugin API is JS |
| — | Engine release tooling | — (build tooling) | 8 | 755 | 6 | 0 | 0 | keep |
| | **Total** | | 3073 | 536,005 | 1016 | 671 | 64 | **to port: 206,429 lines** |

The React UI (≈299 k lines), the opencode engine plugins and the shared UI packages **stay TypeScript**: Tauri hosts the
same UI build, and opencode loads JS plugins. Rust types are exported to TS with `ts-rs` so the UI keeps its contracts.

## 2. Cut-over architecture

The diagram shows the target. Today the test shell is Electron and Node still handles all storage and application routes.

```
            ┌──────────────── Tauri 2 shell (phase 3) ───────────────┐
 React UI ──┤ window.* shim → Tauri commands                         │
            └───────────────┬────────────────────────────────────────┘
                            │ HTTP + SSE (same API, same tokens)
                 ┌──────────▼──────────┐  native route?  ┌──────────────────────────┐
                 │ lawoss-server (axum)├────── yes ─────►│ Rust crates (domain)     │
                 │ owns the port       │                 └──────────────────────────┘
                 └──────────┬──────────┘
                            │ no → streamed proxy (x-lawoss-served-by: node)
                 ┌──────────▼──────────┐       ┌──────────────────┐
                 │ Node server (TS)    ├──────►│ opencode engine  │
                 └─────────────────────┘       └──────────────────┘
```

- The front has existed since 2026-12-27 (`crates/lawoss-server`). Measured against the real server, all
  **69 parameterless GET routes are identical** through the front (volatile `uptimeMs` ignored), and `/sync/events` SSE streams live.
  Reproduce with `lawoss/rust/parity/server-front.sh`.
- Each route group moves to Rust only when its **parity test** is green (direct Node vs. front with the route native).
  The Node server shrinks until it can be removed; the engine stays a separate process.

## 3. Work packages (in order)

Each package is one PR (or a small stack): Rust crate + native route(s) + parity evidence + a `PATCHES.md` row when
an upstream file changes. **Exit for every package:** `cargo test` + parity green in CI, server e2e green with the
route served by Rust, and a route-ledger update (section 5).

A check mark means an implementation exists. [Phase acceptance](PLAN.md#acceptance-still-required) remains open.

### Phase 1: pure domain logic (TS stays authoritative)
| WP | Package | Source | Proof |
|---|---|---|---|
| 1.1 ✅ | Deadline engine (DE/EW/US) + WASM in the server, `LAWOSS_RUST_DEADLINES` | `calendar/deadline-rules.ts` | 175 980-case parity, 0 differences |
| 1.2 ✅ | CZ/SK deadline calculation, rule gate, fingerprints (`lawoss-deadlines-czsk`) | `lawoss/deadlines/{compute,rules,hash}.ts` | 100 000 cases + 3 000 collation probes identical (`parity/czsk.ts`); legal sources verified ([report](legal/2026-12-27-overeni-czsk-lhut.md)); wired via WASM in `deadlines/service.ts` (`LAWOSS_RUST_DEADLINES`) |
| 1.3 ✅ | Core utilities: jsonc, frontmatter, canonical paths, text merge, line diff, hashes. **Done:** text merge = `node-diff3` 3.2.1 `diff3Merge` + `text-merge.ts` (`lawoss-core::{diff3,text_merge}`, JS `\s` and `Array.prototype.slice` semantics kept; 200 012 cases identical, `parity/text-merge.ts`); jsonc read = `jsonc-parser` 3.3.1 `parse(…, {allowTrailingComma:true})` + `printParseErrorCode` (`lawoss-core::jsonc`; exact error codes and UTF-16 offset/length, JS object key order, `__proto__`, `Number()` semantics; 200 000 fuzz cases identical, `parity/jsonc.ts`); jsonc write = `modify` (setProperty + format) + `applyEdits` (`lawoss-core::jsonc_edit`; edits, results and thrown messages incl. V8 TypeErrors; 200 000 cases identical under Node, `parity/jsonc-edit.ts`). jsonc file helpers `readJsoncFile`/`updateJsonc*`/`writeJsoncFile` (`lawoss-core::jsonc_file`; same 422 `invalid_jsonc` details, byte-identical files; 5 000 temp-file cases, `parity/jsonc-file.ts`). frontmatter read = `parseFrontmatter` (`lawoss-core::{yaml,frontmatter}`: gray-matter 4.0.3 + js-yaml 3.15.2 `safeLoad` DEFAULT_SAFE + OpenCode `sanitize` retry; data incl. Date/Buffer, body and exact YAMLException messages; 100 607 cases incl. 592 real `.md` files, `TZ=UTC bun parity/frontmatter.ts`; documented: Date used as a mapping key is stringified in UTC). frontmatter write = `buildFrontmatter` (`lawoss-core::yaml_stringify`: `yaml` 2.8.2 `stringify` defaults — core schema, lineWidth 80, plain/single/double/block scalar choice, `foldFlowLines`, `aliasDuplicateObjects` `&aN`/`*aN` from `Rc` identity; 205 592 cases incl. corpus, shared anchors and spreads with random strings, 0 differences, `TZ=UTC bun parity/frontmatter-build.ts`; the parity run also fixed explicit `!!null` on a non-string node in `yaml.rs`). wiki properties = `yaml` 2.8.2 `parseDocument`/CST port (`lawoss-core::yaml2`, 200 000 CST + 200 000 document cases identical) + `patchWikiProperties` with the zod 4 patch schema (`lawoss-core::wiki_properties`; patched text and ApiError status/code/message identical in 100 000 cases, `TZ=UTC bun parity/wiki-properties.ts`; documented: `%YAML 1.1` pages are rejected with `wiki_property_requires_source`). canonical paths = `projectPathKey`/`pathKeyWithin`/`stripVerbatimPrefix` over a port of Node 24 `path.posix.resolve`/`path.win32.resolve` (`lawoss-core::path_key`, cwd explicit); line diff = `lineChanges` (`lawoss-core::line_diff`, UTF-16 exact); hashes = `hashFile` SHA-256 hex (`lawoss-core::hash`); 320 128 cases identical, `node parity/path-line-hash.ts`. `canonicalProjectPath` (realpath) follows with the filesystem layer in WP 2.2. Plan of the autonomous run: `AUTONOMOUS-RUN.md` | `(root)` utilities, `wiki/line-diff` | property tests (proptest) + corpus parity |
| 1.4 ✅ | Governance: approvals, remembered approvals, audit log, AI-governance policy evaluation. **Done:** audit log = `audit.ts` (`lawoss-core::audit`; the TS source has no hash chain, it is plain per-workspace JSONL with a legacy fallback; byte-identical files and reads in 10 000 mirrored temp-tree cases, `bun parity/audit.ts`). approvals = `approvals.ts` `ApprovalService` + `remembered-approvals.ts` (`lawoss-governance`; remember hashes byte-identical, behaviour identical in 5 000 random scenarios with real timers, `bun parity/approvals.ts`; SQLite file uses the identical schema so existing `remembered-approvals.sqlite` files stay valid). AI governance = `ai-governance.ts` + `ai-governance-engine.ts` + `ai-boundaries.ts` decisions and the zod schemas (`lawoss-governance::ai_governance`, storage injected; 100 000 cases identical, `bun parity/ai-governance.ts`; profile/boundary storage follows with the runtime DB in WP 2.2). org policy wire contract = `packages/types/src/org-policy.ts` (`lawoss-governance::org_policy`; parsed entries byte-identical incl. key order, issues and secret refs in 100 000 cases under bun and Node 24, `parity/org-policy.ts`). org policy state = `org-policy.ts` (`lawoss-governance::org_policy_state`, I/O behind a `Host` trait; 10 000 scenarios incl. sync, ETags, secrets, release and notifications identical, `bun parity/org-policy-state.ts`); engine layer + `org-policy-ai`/`org-policy-items` helpers and permission matching (`lawoss-governance::org_policy_engine`; 20 000 cases incl. exact layer file text, `bun parity/org-policy-engine.ts`). Follow-ups with WP 2.x: real Host, provider blocks/model discovery, Firm Hub blocks | `audit*`, `approvals*`, `ai-governance*`, `org-policy*` | replay of recorded ledgers; identical hashes |
| 1.5 | ISDS (datové schránky) SOAP client | `lawoss/datove-schranky`, `packages/isds` | recorded SOAP fixtures; no live sending in tests |
| 1.6 | Schema bridge: zod → JSON Schema → Rust (`typify`), Rust → TS (`ts-rs`) | `*schema.ts` | generated types compile on both sides; CI drift check |

### Phase 2: server (front is in place; move route groups behind it)
| WP | Package | Routes / scope | Proof |
|---|---|---|---|
| 2.0 ✅ | `lawoss-server` front, streamed proxy, health | all (proxy) | 69/69 GET identical, SSE live |
| 2.1 ✅ | Auth: bearer/host tokens, scopes, CORS, native OPTIONS (`lawoss-auth`) | every route | 52 auth decisions + 8 CORS/OPTIONS cases identical to Node (`parity/auth.sh`) |
| 2.2 🔨 | Store: projects, files, storage paths, atomic writes, watcher. **Done:** real host state (2026-12-31): Node publishes a workspace registry snapshot (`lawoss/rust/workspace-registry.ts`, rewritten on every `config.workspaces`/`authorizedRoots` assignment, 0600, removed only by its owner pid); `lawoss-store::runtime` reads it plus `runtime.sqlite` read-only (`runtimeDbPath`, `resolveWorkspace` read checks, `project_links` → `calendarVisible`) and defers on timekeeping projects, folder errors other than ENOENT/ENOTDIR and firm services on; Node seeding on first resolve is skipped (idempotent, next Node route runs it); `lawoss-governance::runtime_host::RuntimeHost` is the real read-only org-policy Host (`parity/org-policy-runtime.ts`: 300 rows on a real runtime.sqlite, 0 differences); path boundary, viewer guard, root selection (`lawoss-store`, 50 000 cases identical, `parity/store.ts`); atomic writes + per-file locks (`lawoss-store::write`: byte primitives for `POST /files/raw`, `POST /files/sessions/:id/write-batch` and conditional writes; scripted sessions of 10 000 ops leave byte-identical trees, `parity/store-write.ts`). **Open:** text API `PUT /files/content`, project store, watcher, Windows path rules, native routes | `/workspace/:id/files…`, project routes | byte-identical files on disk after scripted sessions |
| 2.3 🔨 | Calendar + deadlines routes natively. **Done:** `…/lawoss/deadlines/availability` (2026-12-30), `GET …/calendar/rules` (2026-12-31), `GET …/calendar` (2027-01-01: `lawoss-store::calendar`, one-sided `CalendarItemSchema` parser that defers whenever zod might reject; `parity/calendar-items.ts` 50 000 items, Rust answered exactly the 12 660 zod accepts, 0 differences). Task part of `…/occurrences` (2027-01-01): `lawoss-store::tasks` (`datedTasks` order `created_at DESC, id DESC`, `rowsToTasks` fallbacks, `dayInZone(…, "Europe/Berlin")` via jiff for strict ISO instants) and `lawoss-core::locale_compare` (ICU order for calendar-value characters, identical in bun, Node 24 and cs/sk/de/en-US/en-GB/pl/fr/hu; other characters defer); `parity/task-occurrences.ts` runs the real `calendarOccurrences` on a real runtime.sqlite, 2 000 scenarios, 0 differences, `parity/locale-compare.ts` 200 000 pairs, 0 differences. iCal expansion stage 1 (2027-01-01): `lawoss-store::ical` (one-sided content-line parser with ical.js unfolding and TEXT unescaping, `ICAL.Time.toString`, `Event.endDate` with DURATION, `wireTime` incl. the ical.js quirk that a computed end uses the item zone, `zonedInstant` gaps/folds deferred, `dayInZone` via jiff) for non-recurring masters (`due`, `single`, VTODO→VEVENT conversion); defers RRULE/RDATE/EXDATE/RECURRENCE-ID, VTIMEZONE, quoted or extra parameters, ical.js zone aliases; `parity/ical-occurrences.ts` against the real `occurrences`, 100 000 cases in TZ=UTC, Europe/Prague and America/Los_Angeles, 0 differences (56 221 answered, 11 557 non-empty; bun only, Node cannot import the server TS). iCal expansion stage 2 (2027-01-01): `lawoss-store::ical_recur`, a statement-by-statement port of ical.js 2.2.1 `RecurIterator` + `RecurExpansion` with the lazy `ICAL.Time` normalisation (setters mark pending, the next getter runs `_normalize`; read/write order matters) for FREQ=DAILY/WEEKLY/MONTHLY with INTERVAL, COUNT, UNTIL, WKST, BYDAY without ordinals (DAILY/WEEKLY), BYMONTHDAY (MONTHLY), EXDATE (`_compare_special`, one-step exdate advance), `seriesStartBefore`, `Event.duration` (DURATION wins over DTEND); RDATE, RECURRENCE-ID exceptions, YEARLY, sub-daily and other BY parts defer. ical.js itself never terminates on rules whose contraction cannot match (DAILY;INTERVAL=7;BYDAY=<other day>, DAILY;BYMONTHDAY=0/negative, HOURLY contractions on DATE starts): Node hangs, Rust stops after 10^7 steps and defers; the generator keeps those out. `parity/ical-occurrences.ts` 100 000 mixed cases × 3 TZ, 0 differences; `PARITY_FOCUS=recur` 100 000 clean series (UTC) + 30 000 each in Europe/Prague and America/Los_Angeles, 87.6 % answered, 30 % non-empty, 0 differences. Stage 2b (2027-01-01): RECURRENCE-ID exceptions without RANGE (strict UID relation, lookup by `toString()` then the UTC form, `backwardsDays`/`laterDays` → `scanUntil`/`reachDays`, the item zone is validated as `zonedInstant` does) and RDATE (merged with the rule in `RecurExpansion.next`, including the ical.js duplicate when a rule date equals the rule's next occurrence; RDATE before DTSTART moves the expansion start; PERIOD values and DATE/DATE-TIME mixes defer). Parity `PARITY_FOCUS=recur` with exceptions and `PARITY_RDATE=1`, 0 differences. Stage 2c (2027-01-01): YEARLY (`expand_year_days` for none/BYMONTH/BYMONTHDAY/BYMONTH+BYMONTHDAY/BYDAY/BYDAY+BYMONTH/BYDAY+BYMONTHDAY(+BYMONTH), `expand_by_day`, `next_year`, `_nextByYearDay` incl. the 366 leap check and the 28-invalid cap, `seriesStartBefore` with 12 × INTERVAL), ordinal BYDAY ±1..5 and BYMONTH for YEARLY, RANGE=THISANDFUTURE exceptions (`rangeExceptions` binsearch incl. the equal-key step back, shift by exception DTSTART − RECURRENCE-ID, exception duration). Parity with `PARITY_YEARLY=1`, `PARITY_RANGE=1`, 0 differences. Native `GET …/calendar/occurrences` (2027-01-01): gate (403) before the range check, `z.iso.date()` + `to > from` + at most 366 days (400 `calendar_range`), last query value wins (`Object.fromEntries`), `RuntimeDb::calendar_occurrences` = items through `item_occurrences` + dated tasks + `sort_by_start`; any deferring item defers the whole project. The registry snapshot now carries `name` (omitted for wiki workspaces, which the wiki store renames in place; Rust defers those). `parity/calendar-rules-route.sh` 616 cases incl. series with exceptions, EXDATE and an unported BYSETPOS rule, 0 differences, 608 served by Rust. Stage 2d part 1 (2027-01-01): MONTHLY BYDAY incl. ordinals (init over the sorted BYDAY list with the `tempLast` choice, `nthWeekDay`, `isNthWeekDay`, `is_day_in_byday`), BYSETPOS for MONTHLY BYDAY, BYDAY+BYMONTHDAY (`_byDayAndMonthDay` incl. the 48-month counter that throws); ical.js Errors other than InvalidRecurrenceRuleError now defer (`failed`). Native `GET …/calendar/export` (2027-01-01): `lawoss-store::ical_write`, a UTF-16 port of ical.js 2.2.1 `parse` → jCal → `stringify` (`_eachLine`, `_handleContentLine`, `_parseParameters` incl. its length arithmetic, RFC 6868, per-type fromICAL/toICAL with `design.strict = true`, recur `_stringToData`, VALUE moved last and only when not the default type) plus `serializeCalendar` refolding; `exportCalendar` profile `calendar` (validations of `parseCalendar`, VTODO→VEVENT with `x-legalwork-*`, double round trip of other components and alarms, UTC VTIMEZONE stub). Defers: `profile=native`, VTIMEZONE in any item, projects with dated non-cancelled tasks (need an `itemCalendar` port), every rejection of `parseCalendar`, date values `getFirstValue()` could not decorate, raw line breaks from `VALUE=…^n`, multi-valued params, float/geo/request-status. `parity/ical-roundtrip.ts` 5 seeds × 40 000 cases (round trip and export), ~48 % answered, 0 differences; `parity/calendar-rules-route.sh` 792 cases, 0 differences, 737 served by Rust. Dated tasks in the export (2027-01-01): `ical_write::task_calendar` ports `itemCalendar` for the item `calendarExportItems` builds (uid `task-<id>@legalwork`, SEQUENCE 0, DTSTAMP/LAST-MODIFIED from `updated_at` ms with seconds truncated like `fromJSDate`, a real day → DATE + next-day DTEND, a strict ISO instant with Z/offset → UTC DATE-TIME; local times, `24:00`, fractional seconds, years outside 1000–9999, REAL `updated_at` and raw CR defer); `DatedTask` gains `description` and `updated_ms`; `tasks::parse_instant` split out of `day_in_berlin`. `parity/ical-roundtrip.ts` with task cases (`PARITY_TASK_MISSES=1` lists what Rust leaves to Node), 0 differences; the route script now seeds dated tasks and checks they are in the Rust export. `profile=native` (2027-01-01): a deadline item's VEVENT (when no VEVENT of its calendar has RRULE/RDATE) becomes a VTODO: properties except dtstart/dtend/status/transp copied without a round trip, the first UID updated in place (params and type kept), DUE from `calculation.cutoff` (calculated) or the start (a day → `zonedInstant(next day, zone)`; an instant with Z/offset; a wall time `YYYY-MM-DDTHH:MM:SS` in the item zone, gaps/folds defer), STATUS COMPLETED/CANCELLED/NEEDS-ACTION, alarms round-tripped. A wall time without seconds always fails in Node (`zonedInstant` compares the formatted wall clock with seconds): Rust defers it. `parity/ical-roundtrip.ts` with both profiles, 5 seeds × 40 000 + TZ=America/Los_Angeles and Asia/Kolkata, 0 differences (~470 native VTODOs with DUE per run); route script 792 cases, 0 differences, 780 served by Rust. VTIMEZONE in the export (2027-01-01): `parseCalendar`'s `getTimeZoneByID` (every VTIMEZONE needs a text TZID, a TZID parameter matching one needs no IANA check), the export's zone map (first definition emitted through the round trip, an identical one skipped by its `toString()` lines, a different one is Node's 422 `timezone_conflict` and defers). Parity with five VTIMEZONE variants and `TZID=Custom` references: 2 × 100 000 cases, 0 differences, ~150 exports with a custom zone per run; route script item with VTIMEZONE in `ws_ok`, exported by Rust. Stage 3 (2027-01-01): embedded VTIMEZONE in `…/occurrences`: `lawoss-store::ical_zone` ports `Timezone._expandComponent` (single DTSTART, RDATE first values, RRULE through the ported `RecurIterator` incl. the UTC UNTIL shift), the stable sort, `_ensureCoverage` (max(year, now) + 5) and `utcOffset` (binsearch, walk, fall-back branch); `LTime.zone` indexes a per-item thread-local registry and `compare` uses `toUnixTime` when a zone is embedded; `ical.rs` resolves TZIDs through `getTimeZoneByID` (first definition, Z wins), `wireTime` → `toJSDate`, `Event.duration` as `subtractDateTz` (instants), RANGE keys and lookups by `toUnixTime`, the UTC exception id through `convertToZone`, `start.zone = exception.startDate.zone`. ical.js caches the hydrated zone per root across requests and appends the whole change list again on each later-year expansion; duplicates only change the fall-back branch for a DAYLIGHT block that lowers the offset, which defers (as do TZID `UTC`, DATE or UTC DTSTARTs in a block, PERIOD RDATEs, params on the core properties, blocks other than STANDARD/DAYLIGHT). `parity/ical-occurrences.ts` `PARITY_VTIMEZONE=1` (nine definition shapes: EU/US/southern rules, fixed, RDATE-only, historic UNTIL switch, UTC start, lowering DAYLIGHT, empty; DST days and hours; TZID on DTSTART/DTEND/EXDATE/RDATE/RECURRENCE-ID/moved starts): 4 × 30 000 in TZ=UTC, Europe/Prague, America/Los_Angeles, Australia/Sydney, 0 differences, ~3 500 non-empty each; every rule-based shape answered with ~200 non-empty results per 20 000. Stage 2d part 2 (2027-01-01): BYYEARDAY (YEARLY only; alone → raw values incl. negatives, with BYDAY → normalised days in `expand_by_day`; BYMONTH/BYMONTHDAY next to it is ical.js' Error and defers; 0 defers) and YEARLY BYSETPOS (only the BYDAY+BYMONTH branch of `expand_year_days` reads it, through `is_day_in_byday` and `check_set_position(i + 1 | i - n)`; other YEARLY shapes ignore it as ical.js does). ical.js loops forever on a YEARLY BYSETPOS that no month can satisfy (Rust stops at 10^7 and defers); `PARITY_RARE=1` keeps BYDAY without ordinals. 4 × 30 000 (incl. `PARITY_VTIMEZONE`, three TZ), 0 differences; per 20 000: 416 non-empty BYSETPOS, 138 BYYEARDAY, 46 BYYEARDAY+BYDAY. Stage 2d part 3 (2027-01-01): BYWEEKNO (`Time.weekNumber` + `weekOneStarts`; DAILY/WEEKLY contraction; WEEKLY's `next_week` jump to 1 January + 7 × week without INTERVAL and `increment_year(1)` on wrap; YEARLY BYDAY+BYWEEKNO keeps every day whose week is not the first list entry, the `indexOf` truthiness; BYMONTH+BYWEEKNO pre-pass with the reused `monthIdx` and `validWeeks[weekIdx]`; BYWEEKNO alone adds no days; MONTHLY, BYMONTHDAY and BYYEARDAY next to it are Errors and defer). With an embedded zone of positive offset, `compare` on `toUnixTime` puts a week-one start before itself and ical.js' zone-blind process-wide `_wnCache` makes the answer depend on earlier requests: Rust defers those. ical.js never terminates on WEEKLY;BYWEEKNO lists that cannot match 1 January (e.g. BYWEEKNO=10): another Node hang, Rust stops at 10^7 and defers. `PARITY_WEEKNO=1` 3 × 10 000 (UTC; Europe/Prague and America/Los_Angeles with `PARITY_VTIMEZONE`), 0 differences, 11 442 answered BYWEEKNO cases, 1 875 non-empty; regression 2 × 20 000 without BYWEEKNO, 0 differences. Stage 2d part 4 (2027-01-02): HOURLY and MINUTELY (`next_generic` chain: BYSECOND, and for HOURLY BYMINUTE, reset to the DTSTART defaults; `increment_generic` for minute/hour, where the lazy normalisation rolls the day before `trunc(x / factor)` is read; BYDAY, BYMONTHDAY, BYMONTH and BYWEEKNO contract; `seriesStartBefore` skips them like `fastForwardFrequencies`). BYHOUR/BYMINUTE/BYSECOND, SECONDLY and BYSETPOS below DAILY still defer; DATE starts and contractions that never match hang or throw in ical.js, Rust stops at 10^7 steps and defers. `PARITY_SUBDAILY=1`: UTC 10 000 (4 473 sub-daily answered, 828 non-empty), America/Los_Angeles with VTIMEZONE+RDATE+RANGE 10 000 (2 611 / 455), Europe/Prague with VTIMEZONE 5 × 1 000 (2 045 / 286), regression 10 000 (YEARLY/WEEKNO/RARE/MONTHLY_BYDAY), all 0 differences. Large sub-daily batches produce hundreds of MB of JSON: run them in chunks of ≤ 1 000 (bigger runs were killed by the OS). **Next:** writing calendar routes (create/update/import) after the store; writing routes after the store | `/workspace/:id/calendar…`, `/workspace/:id/lawoss/deadlines…` | Node vs. Rust route parity |
| 2.4 | Back office, time capture, tasks | back-office routes (36) | parity + e2e suites already in TS |
| 2.5 | Engine supervisor: spawn/health/restart of opencode, generated config | engine/runtime modules | restart and crash-recovery e2e |
| 2.6 | Sessions, queue, assistant, SSE sync events | session + `/sync/events` | queue semantics e2e; event-stream diff |
| 2.7 | MCP and connectors (rmcp), OAuth flows | connectors | recorded OAuth fixtures |
| 2.8 | Skills, plugins, marketplace (same package format) | skill routes | install/upgrade of real packages |
| 2.9 | Documents: PDF text, OCR orchestration (tesseract), Office/Word endpoints | ocr/pdf/office routes | golden documents incl. broken font encodings |
| 2.10 | Providers, models, platform (Eigenwelt), research (RIS) | provider routes | recorded HTTP fixtures |
| 2.11 | Views, reviews, scheduled tasks, push, drafts | remaining routes | parity |
| 2.12 | Orchestrator → `lawoss-cli`; data-service → axum | `apps/orchestrator`, `data-service` | existing CLI tests |
| 2.13 | Remove the Node server from the alpha (front without upstream) | — | full e2e on Rust only, 2 weeks of green alpha |

### Phase 3: desktop
| WP | Package | Scope | Proof |
|---|---|---|---|
| 3.1 | Tauri 2 shell loading `apps/app` build; starts `lawoss-server` | `apps/desktop/electron` main | app starts, onboarding e2e |
| 3.2 | IPC shim: 61 `ipcMain` handlers → Tauri commands with the same `window.*` API | preload + handlers | per-handler contract tests |
| 3.3 | Native features: notifications, `lw-recording` protocol, file pickers, deep links, Office sideload | desktop modules | manual + e2e on the isolated Mac |
| 3.4 | Audio capture (cpal / ScreenCaptureKit) | `electron/audio` | recorded-audio comparison |
| 3.5 | Updater, signing, notarisation, SignPath, release evidence | release workflows | signed alpha installs on clean machines |
| 3.6 | Electron removed after one release with the Tauri build | — | no fallback used in alpha telemetry/logs |

### Phase 4: optional (separate ADR)
Agent sandbox and browser automation (`lawoss-sandbox`), WASM for the Word add-in, local embeddings.

## 4. Rules that make this safe

1. **TS is the oracle until a package is signed off.** No behaviour change in a port PR; fixes go to TS first, then both.
2. **Same API, same data on disk.** A user can switch back to the Node path at any time without migration.
3. **Every native route is listed in the ledger** (section 5) with its parity evidence.
4. **Green-zone first.** Rust code lives in `lawoss/rust/**`; upstream files change only through rows in `PATCHES.md`.
5. **Legal content is verified at its source.** CZ/SK rules cite e-Sbírka/Slov-Lex with the effective-version date.
6. **Reproducible artifacts.** Generated binaries (WASM) are built in the pinned container; CI compares bytes.

## 5. Route ledger (served natively by Rust)

| Route | Since | Replaces | Evidence |
|---|---|---|---|
| `GET /lawoss/rust/health` | 2026-12-27 | — (new, LAWOSS-only) | `crates/lawoss-server/tests/proxy.rs` |
| `OPTIONS *` (CORS preflight) | 2026-12-27 | Node pre-routing 204 + `withCors` | `parity/auth.sh`: 8/8 identical |
| `GET /lawoss/rust/whoami` | 2026-12-27 | — (new, LAWOSS-only, client auth) | `lawoss-auth` matrix |
| `GET /lawoss/rust/auth-probe` | 2026-12-27 | — (test-only, `LAWOSS_RUST_AUTH_PROBE=1`) | used by `parity/auth.sh` |
| `GET /workspace/:id/lawoss/deadlines/availability` | 2026-12-30 | `lawoss/deadlines/routes.ts` | `parity/deadlines-availability.sh`: 24/24 identical (3 switch values × 2 ids × 4 credentials) |
| `GET /workspace/:id/calendar` | 2027-01-01 | `routes/calendar.ts`, `calendar/store.ts` | `parity/calendar-rules-route.sh`: identical with items created through Node, a deleted copy, a conflict and a damaged row (deferred, 500 from Node on both); `?deleted=` decoded like `URLSearchParams` |
| `GET /workspace/:id/calendar/rules` | 2026-12-31 | `routes/calendar.ts` | `parity/calendar-rules-route.sh`: 220/220 identical with the list route, 216 native (11 ids incl. `rem_` alias, missing folder, unauthorized root, owner/member/damaged links × 4 credentials); `parity/calendar-rules.ts`: body bytes and `codeHash` identical |

The desktop uses `--desktop-stdio` with private stdin credentials, an ephemeral loopback port and shutdown on EOF. The standalone front can take its configuration from `server.json` or the environment. Keep real credentials out of command arguments.
Without them the front defers every authenticated route to Node. Engine/wiki agent tokens and Office `office_…` tokens always
defer to Node until the wiki-agent runtime (WP 2.6) and the Office connection (WP 2.9) are ported.

Every other route, including storage, is proxied to Node. The fallback endpoint is the same embedded Node generation. Restarting creates a new front. The default desktop has no Rust listener.

## 6. Resume here

1. `cd lawoss/rust && cargo test --locked --workspace && ./parity/run.sh 6` (deadlines) and `./parity/server-front.sh` (front).
2. Open the first unchecked work package above; the log at the end of `PLAN.md` says what happened last.

## Storage findings after integrating #850

- **F-2.2-1 resolved in both implementations.** Keep `floor(mtimeMs):size`. If the new whole millisecond has not advanced, request the previous whole millisecond plus one. Return the filesystem timestamp at full precision. Equal-size competing updates with the same revision permit one winner. The parity driver checks each runtime against its own filesystem clock.
- **F-2.2-2 resolved in both implementations.** Remove only a successfully created, unrenamed temporary file, including on failed rename. Preserve a competing writer’s file and the primary error. Compare leftovers on both sides. A partial lock acquisition releases its entries on cancellation.
- The Rust write path syncs the temporary file before rename. This does not guarantee directory durability. The POSIX exercise does not cover Windows, native HTTP, or BOM/UTF-16 conditional text comparisons. Keep those routes on Node.
