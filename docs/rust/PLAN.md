# LAWOSS in Rust — migration plan

**Implementation in progress.** The workspace, deadline adapters, HTTP front and POSIX write primitives are implemented. Phase acceptance is pending. See [`PORTING.md`](PORTING.md) (started 2026-12-27, branch `rust/foundation-deadlines`).
Decision: per VŘ (2026-12-27), MČ decided ADR 0029 positively; MČ's confirmation is not yet recorded in the ADR PR.
Record: [ADR 0029](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/blob/adr/0029-rust-jadro/decisions/0029-postupny-prechod-na-rust.md),
under review in [lawOSS-like-SK-CZ#184](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/pull/184). Merging to `dev` still follows
ADR 0011 (PR review by MČ). This file tracks execution, not the decision.

### Acceptance still required

The [decision record](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/pull/184) describes napi-rs. The implementation uses WebAssembly for the portable calculations and layout resize. Record that substitution with MČ. Link the upstream LegalWork discussion before replacing server behavior. Require two weeks of green alpha parity, end-to-end coverage through each native path and MČ confirmation for each phase. Check marks in this log describe individual implementations only. A successful proxy comparison verifies forwarding. It cannot certify native handling of a proxied route or legal correctness.

## 1. Goal

Move LAWOSS from Electron + Bun/Node (TypeScript) to a **Rust core and a Rust desktop shell**, keeping
the React UI as long as it serves us. Expected wins:

- **Smaller and faster:** today's macOS zip is about 390 MB. Tauri 2 plus a Rust server should land
  under 80 MB, start in under 1 s, and idle well below Electron's RAM use.
- **Correctness for legal logic:** deadlines, fee tariffs (AAT/ČAK), ISDS, insolvency calculations,
  approval gates and audit trails become typed, exhaustively matched, and property-tested.
- **Security:** a memory-safe core, a narrow IPC surface, a capability-based sandbox for agent tools,
  and reproducible, signable single binaries (SignPath / Apple notarisation, see #686).
- **Portability:** one `lawoss-core` library usable from the desktop, a headless server, a CLI and
  WASM (the Word add-in and browser extension).

Non-goals (for now): rewriting the React UI, replacing the OpenCode engine, or breaking upstream syncability
with LegalWork before Rust parity is proven.

## 2. Current architecture (measured 2026-12-27)

| Part | Tech | Size |
|---|---|---|
| `apps/app` | React + Vite UI, Word task pane | ~2 400 files / 388 k lines |
| `apps/server` | Bun/Node HTTP API, filesystem-backed, zod schemas | ~1 900 files / 298 k lines |
| `apps/desktop` | Electron main process + native helpers | ~14 files / 4 k lines |
| `apps/orchestrator` | Bun CLI | ~7 k lines |
| `data-service` | TS service | ~23 k lines |
| `packages/*` | isds, openui, types, ui, opencode-release, MCPs | — |
| engine | bundled `opencode` binary, spawned as `opencode serve` | external |

## 3. Strategy: strangler fig, parity first

1. **Never a big-bang rewrite.** Each module is ported behind its existing HTTP/IPC contract. The TS
   implementation stays the oracle until the Rust one passes the **same fixtures** (golden tests).
2. **Pure domain logic first**, I/O later, UI last (or never).
3. **Contracts are generated, not duplicated:** zod schemas → JSON Schema → Rust types (`typify`/`schemars`),
   and Rust → TS types via `ts-rs`, so both sides cannot drift.
4. **Dual-run in CI:** for every ported module, a parity job feeds identical inputs to TS and Rust and diffs
   the outputs.
5. **Upstream-friendly:** Rust code lives in new files (`lawoss/rust/**`, green zone). Upstream files change
   only through small, documented hooks recorded in `PATCHES.md`.

## 4. Target architecture

```
lawoss/rust/                      Cargo workspace
  crates/
    lawoss-dates        civil dates, time zones (jiff), working-day calendars
    lawoss-deadlines    deadline rule engine (DE/EW/US today; CZ/SK next)
    lawoss-schema       shared types generated from zod JSON Schema; ts-rs exports
    lawoss-store        filesystem-backed project/matter storage, atomic writes, file watching
    lawoss-audit        append-only hash-chained audit and approval ledger
    lawoss-isds         Czech data boxes (ISDS) SOAP client
    lawoss-ocr          doc → markdown pipeline (pdf text, tesseract, cloud fallback)
    lawoss-engine       supervisor for the opencode engine process + SSE bridge
    lawoss-server       axum HTTP API, drop-in for apps/server routes
    lawoss-napi         napi-rs bindings, so Node can call Rust during the transition
    lawoss-wasm         wasm-bindgen build for the Word add-in / browser
  apps/
    lawoss-desktop      Tauri 2 shell hosting apps/app (replaces Electron)
    lawoss-cli          headless CLI (orchestrator replacement)
```

Key libraries: `tokio`, `axum`, `serde`, `jiff` (IANA time zones/DST), `thiserror`, `tracing`,
`notify`, `rusqlite` (where an index is needed), `reqwest` + `rustls`, `tauri` 2, `napi-rs`, `proptest`, `insta`.

## 5. Phases

### Phase 0: foundation (now)
- [x] Plan in the repository (`docs/rust/PLAN.md`).
- [x] Cargo workspace `lawoss/rust`, toolchain pin, fmt/clippy settings.
- [x] `lawoss-dates`: ISO day arithmetic, weekday, Easter, nth/last weekday.
- [x] `lawoss-deadlines`: full port of `apps/server/src/calendar/deadline-rules.ts`, with all test cases
      and the recorded LTO/Gebühren-Portal oracle fixtures.
- [x] Parity harness `lawoss/rust/parity/run.sh`: a seeded corpus (every day of 2020–2035 ± probes, all
      rules, random facts) runs through TS and Rust and diffs day, cutoff, zone, skill, trace, echoed input and refusals.
- [x] CI workflow `.github/workflows/ci-rust.yml` (fmt, clippy `-D warnings`, tests, parity).
- [ ] Generate `DeadlineInput` from the zod schema (JSON Schema → Rust) instead of hand-mirroring it.
- [x] ADR 0029 drafted (lawOSS-like-SK-CZ#184), written confirmation by MČ pending.

### Phase 1: Rust inside the existing app (WebAssembly, then napi-rs where needed)
- [x] `lawoss-deadlines-wasm` (a JSON ABI with no JS glue) is embedded by `scripts/gen-deadlines-wasm.sh` into
      `apps/server/src/lawoss/rust/deadlines-wasm.generated.ts` and SHA-256-checked before it is loaded.
      **Why WASM, not napi-rs:** deadlines run inside the hash-verified skill call (`calendar/skills.ts`), and the
      server is a Bun-compiled binary for 5 targets. One portable `.wasm` avoids a native-addon build matrix and signing.
      Future native bindings need a separate evaluation. The [layout worker](../../lawoss/ocr/README.md) already uses a bounded Wasm kernel.
- [x] Hook `withRustDeadline` in `calendar/skills.ts` (+1 import, +1 wrapper, recorded in `PATCHES.md`). Modes come from
      `LAWOSS_RUST_DEADLINES`: `off` (default), `shadow` (TS answers, Rust compared, mismatches logged), `rust`.
- [x] Server tests pass in all three modes (calendar, skills, skill composition: 176/176). Parity also runs against the shipped WASM.
- [x] Reproducible WASM: built in a digest-pinned `rust:1.100.1-slim` linux/amd64 container with toolchain 1.101.0
      from `rust-toolchain.toml` and fixed, remapped paths (no home paths in the binary). CI rebuilds it and compares bytes.
      Lesson: native macOS and Linux builds of the same source differ (667 397 vs 668 172 B), so never generate it natively.
- [ ] Alpha build with `LAWOSS_RUST_DEADLINES=shadow` and collection of mismatch logs (needs the ADR + MČ).
- [ ] Settings toggle in the native Settings screen (no parallel LAWOSS settings), only after shadow is green.
- Port further pure modules: CZ/SK deadlines (`lawoss/deadlines`, rule packs), fee calculations,
  `wiki/line-diff`, `views/schema` validation, hashing/ledger (`deadlines/ledger.ts`, `hash.ts`).
- Add **Czech and Slovak** deadline rules natively in Rust (§ 57 o. s. ř., § 121 ff. SŘ, SK CSP),
  with fixtures checked against e-Sbírka/Slov-Lex text.
- Exit: Rust paths are on by default in alpha builds, and the parity jobs are green for 2 weeks.

### Phase 2: Rust server (axum) behind the same API
- [x] Front `lawoss-server` (axum) with streamed proxy to Node and `x-lawoss-served-by`; 69/69 GET routes identical
      against the real server, live SSE (`parity/server-front.sh`).
- [x] WP 2.1 auth (`lawoss-auth`): 52/52 decisions and 8/8 CORS/OPTIONS cases identical to Node (`parity/auth.sh`).
- `lawoss-server` implements routes group by group (calendar → deadlines → projects/files → approvals
  → back office → assistant). Unported routes go through a reverse proxy to the Node server.
- Engine supervisor in Rust (spawn `opencode serve`, health check, restart backoff, SSE relay).
- Storage: same on-disk layout as today, so data migrates zero-copy and rollback stays possible.
- Exit: the Node server is no longer started in alpha; the e2e suite passes against Rust.

### Phase 3: Tauri 2 desktop shell
- Replace `apps/desktop/electron` with `lawoss-desktop` (Tauri 2), loading the existing `apps/app` build.
- Re-implement the Electron IPC surface (preload API) as Tauri commands, one by one, with a
  compatibility shim exposing the same `window.*` API to the UI.
- Native pieces: notifications, the `lw-recording` protocol, the file picker, auto-update (Tauri updater
  + the existing `latest-mac.yml` channel), deep links, Office sideload.
- Signing: Apple notarisation + SignPath on Windows; release evidence JSON stays.
- Exit: alpha users get the Tauri build; Electron is kept one release as a fallback.

### Phase 4: ambitious (optional, decided by ADR)
- Port the agent runtime's tool host to Rust with a capability sandbox (seatbelt / landlock / AppContainer).
- `lawoss-wasm` for the Word add-in calculations offline.
- Evaluate a Rust UI (Dioxus/Leptos) only if the React UI becomes a bottleneck. It is **not** assumed.
- Local inference/embeddings via `candle` for fully offline memory search.

## 6. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Upstream LegalWork sync gets harder | Rust lives in new files; hooks are tiny and listed in `PATCHES.md`; TS stays the fallback until parity |
| Behaviour drift in legal calculations | golden fixtures + dual-run parity CI; TS remains the oracle until sign-off |
| Electron-only APIs (Office, recording) | shim layer; port per API with e2e; keep Electron one release |
| Team velocity / Rust skills | start with small pure crates; strict clippy; documented patterns in this file |
| Scope creep | each phase has an exit criterion; Phase 4 needs a separate ADR |

## 7. How to resume work

```sh
cd lawoss/rust
cargo test --locked --workspace          # all Rust tests incl. deadline fixtures
cargo clippy --locked --workspace --all-targets -- -D warnings
```

Read the **Log** below for the latest state, then pick the first unchecked item in the current phase.

## 8. Log

- 2026-12-27: Plan created. Workspace `lawoss/rust` with `lawoss-dates` and `lawoss-deadlines` (a port of
  `deadline-rules.ts` v2026.10.04.1). All TS test cases and oracle fixtures were ported as Rust tests.
  Parity harness: 175 980 cases (70 255 results, 105 725 refusals), **0 differences**; TS 5.6 s vs
  Rust 1.3 s, including process start and JSON. Added CI workflow `ci-rust.yml`.
  Next: the ADR in the coordination repo; then phase 1 (`lawoss-napi`, flag `LAWOSS_RUST_DEADLINES`).
- 2026-12-27: ADR 0029 proposal opened as lawOSS-like-SK-CZ#184.
- 2026-12-27: At VŘ's instruction, phase 1 work continues on branch `rust/phase1-napi` **on the assumption that MČ will
  approve**. This is not a recorded decision: ADR 0029 stays `návrh`, and nothing merges to `dev` until MČ responds.
  Done: WASM crate, server hook (default off), shadow/rust modes, tests in 3 modes, parity on WASM (175 980 / 0 diffs),
  reproducible build. Next: CZ deadline rules (o. s. ř. § 57, správní řád § 40) as a Rust-native rule pack, verified via e-Sbírka.
- 2026-12-27: VŘ reports that MČ decided ADR 0029 positively (not yet confirmed by MČ in lawOSS-like-SK-CZ#184).
  Prepared the complete porting program `PORTING.md` (generated inventory: 3 071 files; 205 861 lines to port,
  21 domains, 671 routes, 64 IPC handlers; UI stays TS). Phase 2 started: `lawoss-server` front, end-to-end against
  the real Node server: 69/69 GET routes identical, SSE live.
- 2026-12-27: WP 2.1 done: `lawoss-auth` (bearer/host tokens with exact `/^Bearer\s+(.+)$/i` semantics, scopes,
  CORS), native OPTIONS preflight, config resolution as in `config.ts`. Agent and Office tokens defer to Node.
  Next: WP 1.2 (CZ/SK deadlines).
- 2026-12-27: WP 1.2 done: `lawoss-deadlines-czsk` (port of compute/rules/hash incl. the legal gate; checksums of the
  bundled packs verify; JS `localeCompare` + array-index key order reproduced). Parity: 100 000 cases, 0 differences.
  Legal sources verified in e-Sbírka (o. s. ř. §§ 57, 204; 245/2000 Sb.) and Slov-Lex (CSP §§ 121, 362; 241/1993 Z. z.):
  rules match; two citation findings (CZ-1, SK-1) for the reviewing lawyer. Packs stay `synthetic_only`.
  Not yet wired into the server (the gate makes it inert); next: WP 2.2 store or wiring via WASM like WP 1.1.
- 2026-12-27: WP 1.2 wired into the server. The WASM module gains `lawoss_czsk_select` / `lawoss_czsk_calculate`;
  `apps/server/src/lawoss/rust/czsk.ts` replaces the `compute.js` import in `deadlines/service.ts` behind the same
  `LAWOSS_RUST_DEADLINES` switch (off default / shadow / rust). Rule packs and holiday sets still come from the
  checksum-verified TS catalogue; the selected rule object is always the TS one. Tests: every 2026 trigger day for
  synthetic + CZ + SK packs identical; deadlines suite 50/50 in shadow and rust with 0 mismatch reports.
  `gen-deadlines-wasm.sh` now mounts the whole repo (the crate embeds the rule packs).
- 2026-12-28: WP 2.2 started with the security core of the file store: `lawoss-store` ports
  `resolveWorkspaceFilePath` (links, missing ancestors, dangling/cyclic links, preserveLeaf), `recheckWorkspaceFilePath`,
  `isSensitiveWorkspacePath` (incl. JS regex line-terminator semantics), `viewerProtectedPaths`,
  `resolveReadableWorkspaceFilePath`, `resolveWorkspaceFile` and `isPathWithin`. Parity on a real tree with
  symlinks (in/out/dangling/cycle/aliased root and config): 50 000 cases, 0 differences; in CI (20 000).
  POSIX only; Windows rules are a follow-up. Not yet used by any route.
- 2026-12-28: WP 2.2 atomic writes and locks: `lawoss-store::write` (canonicalFilePath, FileLocks with sorted
  multi-path locking and pruning, fileRevision, statWithAdvancedMtime, atomic_replace with O_EXCL temp + fsync +
  rename + cleanup, file-session write, PUT /files/content core, writeConditionalText incl. no-symlink rule and
  mode preservation). Tests: 32 concurrent If-Match writers → exactly one winner; 200 opposite-direction lock pairs
  without deadlock; no leaked lock entries or temp files. Parity: 10 000-op scripted session, outcomes identical and
  trees byte-identical (content, mode, links). Findings F-2.2-1 (revision collision) and F-2.2-2 (TS temp-file leak)
  in PORTING.md.
- 2026-12-28: Integration branch `rust/main` (from `dev` at that time). All Rust-port PRs target it:
  #844 → `rust/main`, stacked #846 → #844, #847 → #846; #850 (TS fixes F-2.2-1/F-2.2-2) → `rust/main`.
  `dev` stays untouched until MČ approves merging `rust/main` into `dev` as one reviewed step (ADR 0011).
  New Rust work: branch from `rust/main` (or the top of the stack), PR into `rust/main`. Keep `rust/main`
  current by merging `dev` into it, never the other way without review.


- 2026-12-28. The [desktop test build](TEST-APP.md) depends on #847, which includes #844, #846 and the #850 reference fixes. See the [packaged benchmarks](benchmarks/2026-12-28.md). The [route ledger](PORTING.md#5-route-ledger-served-natively-by-rust) describes the native surface.
- Desktop credentials travel through a private pipe. The front announces its own loopback port and must pass a bounded health probe before publication. The renderer follows replacement and fallback via desktop IPC. The separately packaged macOS Rust app defaults to shadow and keeps live file notifications. It rechecks active project configuration fingerprints three seconds after the previous check finishes, with at most two fingerprint reads globally. Set `LAWOSS_RUST_POLL_RELOAD=0` to use native reload watchers. Set `OPENCODE_FILEWATCHER_DISABLE=0` to restore the engine's own live reload. The normal application keeps its existing defaults.
- Shadow uses the TS result or original TS error even if the verified deadline module cannot initialize. The layout worker separately verifies the resize module and recomputes a complete tensor in JS on failure. Packaging requires a working Wasm path.
