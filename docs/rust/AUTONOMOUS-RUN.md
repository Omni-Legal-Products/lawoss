# Autonomous porting run (started 2026-12-31)

The owner (VŘ) asked for the port to proceed **without his intervention**. This file is the
execution order and the rules for that run; `PORTING.md` remains the program of record
(work packages, route ledger). Resume from the first unchecked item.

## Rules of the run

1. Branch `rust/test-app` (worktree `~/Projects/lawoss-rust-app`); integration PRs target
   `rust/main`. Never merge: every PR waits for MČ review (ADR 0011). Never touch the other
   agent's worktrees (`~/Projects/lawoss`, `.work/windows-ci`); coordinate on PR #851.
2. Every ported unit ships with a parity script in `lawoss/rust/parity/` comparing it with the
   TypeScript original (randomised + edge corpus, ≥100 000 cases for pure logic, 0 differences),
   plus `cargo fmt`, `cargo clippy -D warnings`, `cargo test`.
3. TypeScript stays authoritative until a route is switched in the Rust front; switching is
   per route, behind the existing proxy fallback, and recorded in the route ledger.
4. No live external side effects in tests (no ISDS sending, no real OAuth, no provider calls).
5. Legal content (deadline rules, holidays) stays `synthetic_only` / provisional until MČ and VŘ
   approve it; the run does not approve rules.
6. Commit per finished unit (`Co-authored-by: Perplexity <noreply@perplexity.ai>`), push, update
   `PORTING.md` and this checklist. Stop and report only on a real blocker (missing credentials,
   destructive action, legal decision).

## Execution order

### WP 1.3 core utilities
- [x] text merge (diff3) — 200 012 cases
- [x] jsonc read: `parse` + `printParseErrorCode` — 200 000 cases
- [x] jsonc write (200 000 cases, 0 differences): `modify` (setProperty + format) + `applyEdits`, used by
      `updateJsoncTopLevel`/`updateJsoncPath` and the desktop opencode migration
- [x] `readJsoncFile` / `updateJsonc*` / `writeJsoncFile` file helpers in Rust (same 422 details)
- [x] frontmatter read (100 607 cases, 0 differences under TZ=UTC): `parseFrontmatter` = gray-matter 4.0.3
      (engine selection, `---lang`, excerpt off, JS engine disabled) over **js-yaml 3.15.2
      `safeLoad`** (loader ~1 900 lines + DEFAULT_SAFE schema: timestamps → Date, merge keys,
      binary, omap/pairs/set) + the OpenCode `sanitize` retry.
- [x] `buildFrontmatter` = `yaml` 2 `stringify` (`lawoss-core::yaml_stringify`, `parity/frontmatter-build.ts`, 205 592 cases, 0 differences).
- [x] `yaml` 2.8.2 parse pipeline (`lawoss-core::yaml2`: lexer, CST parser, composer = `parseDocument`
      with `keepSourceTokens`; `parity/yaml2-cst.ts` 200 000 and `parity/yaml2-doc.ts` 200 000 cases, 0 differences)
- [x] `wiki/properties.ts` `patchWikiProperties` + zod schema (`lawoss-core::wiki_properties`,
      `parity/wiki-properties.ts` 100 000 cases, 0 differences; deviation: `%YAML 1.1` pages → `wiki_property_requires_source`)
- [x] canonical paths, line diff, hashes (`lawoss-core::{path_key,line_diff,hash}`, `parity/path-line-hash.ts`
      under Node 24, 320 128 cases, 0 differences). `canonicalProjectPath` (realpath + 10 s cache) moves
      with the filesystem layer in WP 2.2.

### WP 1.4 governance
- [x] audit log (`apps/server/src/audit.ts`): the source has **no hash chain** — it is a plain
      per-workspace JSONL (`recordAudit`, `readLastAudit`, `readAuditEntries`, legacy path fallback).
      Ported as `lawoss-core::audit`, `parity/audit.ts` 10 000 mirrored temp-tree cases, 0 differences.
      A tamper-evident chain would be a new feature (needs an ADR and MČ decision), not a port.
- [x] approvals + remembered approvals (`lawoss-governance`: `ApprovalService` on tokio, SQLite store
      with the same schema/statements via rusqlite; `parity/approvals.ts` 5 000 random step scenarios —
      respond/always, native, abort, timeout, host handlers, failing storage, dispose — 0 differences)
- [x] AI-governance policy evaluation (`lawoss-governance::ai_governance`: governed engine routes,
      „AI hranice“ read/admission/dispatch/capabilities, profile + intent schemas, eligibility and
      `evaluateTransfer`; `parity/ai-governance.ts` 100 000 cases with storage mocked, 0 differences)
- [x] org policy wire contract (`lawoss-governance::org_policy`: key catalog, `parseOrgPolicyEntries`,
      `orgPolicyIssues`, `orgPolicySecretRefs`; zod 4 semantics incl. trim, defaults, shape key order,
      `__proto__` skipping and WHATWG URL checks; `parity/org-policy.ts` 100 000 cases, 0 differences under
      both bun and Node 24)
- [x] org policy state (`lawoss-governance::org_policy_state`: stored row, active/lapsed/none, applied +
      locked, release, view, requireOrgPolicy*, secrets, syncOnce/pull/pullSecrets with ETags behind a
      `Host` trait; `parity/org-policy-state.ts` 10 000 scenarios with mocked connection/DB/fetch, 0 differences)
- [x] engine layer + AI/items helpers (`lawoss-governance::org_policy_engine`: permission matching,
      enforced minimum, layer + exact file text, engine ids, model selection, enabled providers, OCR view,
      connectors, hub kinds; `parity/org-policy-engine.ts` 20 000 cases, 0 differences)

WP 1.4 closed 31. 12. 2026. Still with the I/O layers (WP 2.x): real Host (HTTP, runtime DB,
Eigenweltu connection), provider definitions and model discovery (`orgChatProviderBlocks`),
Firm Hub connector blocks.

`remembered-approvals.sqlite` compatibility verified 31. 12. 2026: `parity/remembered-sqlite.ts`
(TS writes → Rust reads, Rust writes/forgets → TS reads, TS forget-all → Rust empty; bun:sqlite with
the real `openRememberedApprovalStore` and node:sqlite with the statements from source) and
`parity/approvals.ts --sqlite` (3 000 scenarios on real files, tables compared, 0 differences).

### WP 2.2 / 2.3 store and calendar routes
- [x] project-sync store read path → `calendarVisible` → native `GET …/calendar/rules` (31. 12. 2026,
      registry snapshot from Node + read-only runtime.sqlite; real org-policy `RuntimeHost`)
- [x] calendar store read path `GET …/calendar` (1. 1. 2027)
- [x] task store read path + localeCompare sort for occurrences (1. 1. 2027)
- [x] iCal expansion stage 1: non-recurring items (1. 1. 2027)
- [x] iCal expansion stage 2: RRULE DAILY/WEEKLY/MONTHLY + EXDATE, faithful RecurIterator (1. 1. 2027)
- [x] iCal stage 2b: RECURRENCE-ID exceptions (no RANGE), RDATE (1. 1. 2027)
- [x] iCal stage 2c: YEARLY, RANGE=THISANDFUTURE, ordinal BYDAY + BYMONTH for YEARLY (1. 1. 2027)
- [x] native `GET …/calendar/occurrences` (1. 1. 2027; registry snapshot carries `name`)
- [x] iCal stage 2d part 1: MONTHLY BYDAY (ordinals, BYSETPOS, +BYMONTHDAY) (1. 1. 2027)
- [ ] iCal stage 2d part 2: BYWEEKNO, BYYEARDAY, YEARLY BYSETPOS, sub-daily
- [x] occurrences route on the test app (1. 1. 2027: 168 cases, 0 differences, all Rust; the test app has no calendar items yet, so only empty lists were compared)
- [x] native `GET …/calendar/export` profile calendar (1. 1. 2027; `ical_write.rs`, parity 200 000 cases + route 792 cases, 0 differences)
- [x] dated tasks in the native export (1. 1. 2027; `task_calendar` = `itemCalendar` port)
- [x] `profile=native` of the export (1. 1. 2027; deadline VEVENT → VTODO with DUE)
- [x] VTIMEZONE in the export (1. 1. 2027; zone map, conflicts defer)
- [x] stage 3: embedded VTIMEZONE in occurrences (1. 1. 2027; `ical_zone.rs`, 120 000 cases × 4 TZ, 0 differences)
- [x] stage 2d part 2: BYYEARDAY and YEARLY BYSETPOS (1. 1. 2027); BYWEEKNO and sub-daily still defer
- [ ] stage 2 series (RecurIterator, exceptions), stage 3 VTIMEZONE; then native occurrences and export; Eigenwelt account path of the Host
      (only with `LAWOSS_EIGENWELT_ACCOUNT=1`, defers today)
- [ ] remaining read-only store routes, then atomic writes + watcher

### WP 1.5 / 1.6
- [ ] ISDS SOAP client on recorded fixtures
- [ ] schema bridge (zod → JSON Schema → typify; ts-rs back)

### Phase 2 route groups (2.4 → 2.12), then 2.13 Node removal, then Phase 3 (Tauri)

Each group: inventory routes → port read routes → port write routes → e2e on the test app →
ledger update → test-app release (`alpha-rust-v0.0.N`) when a user-visible group lands.

- [x] 2027-01-01: test app rebuilt from 682048e73 (calendar, export, VTIMEZONE, BYYEARDAY/BYSETPOS); calendar routes served by Rust, unauthenticated requests get 401.
- [x] 2027-01-01: test app rebuilt with the Rust front feature switches (1954a5cbd); with the TEST recurring/zoned events all 7 calendar and deadline routes are served by Rust and byte-identical to Node.
- [x] 2027-01-01: iCal BYWEEKNO ported (DAILY/WEEKLY/YEARLY incl. ical.js quirks); PARITY_WEEKNO 30 000 cases, 0 differences; new Node hang: WEEKLY;BYWEEKNO without a reachable week.
- [x] 2027-01-02: iCal HOURLY/MINUTELY ported; PARITY_SUBDAILY ~9 100 answered sub-daily cases in UTC, Prague and LA (embedded zones), 0 differences.
