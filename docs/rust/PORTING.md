# LAWOSS → Rust: complete porting program

Companion to [`PLAN.md`](PLAN.md) (why and phases). This file lists **every** part of the code base,
where it goes, in which order, and how each step is proven correct. Regenerate the inventory after each upstream sync:

```sh
python3 lawoss/rust/scripts/inventory.py --check   # fails if a new upstream file maps to no domain
```

Decision: [ADR 0029](https://github.com/Omni-Legal-Products/lawOSS-like-SK-CZ/pull/184). Status in this repo (2026-12-27):
**accepted per VŘ, who reports MČ's positive decision; MČ's confirmation is not yet recorded in the ADR PR.**

## 1. Scope (generated 2026-12-27 from `dev` @ 2a7fd5d)

| Phase | Domain | Target crate | Files | Lines | Test files | Routes | IPC | Strategy |
|---|---|---|---:|---:|---:|---:|---:|---|
| 1 | Datové schránky (ISDS) | lawoss-isds | 31 | 5,760 | 16 | 23 | 0 | SOAP client, parity on recorded fixtures |
| 1 | Core utilities, wiki text | lawoss-core | 43 | 5,678 | 34 | 0 | 0 | pure, property-tested |
| 1 | Approvals, audit, AI governance | lawoss-governance | 32 | 3,998 | 37 | 12 | 0 | hash-chained ledger; human gate |
| 1 | Calendar, deadlines, calculations | lawoss-deadlines, lawoss-calendar | 37 | 2,576 | 22 | 7 | 0 | pure logic first, store in phase 2 |
| 2 | HTTP server, routing, native API | lawoss-server (axum) | 84 | 21,144 | 42 | 547 | 0 | proxy fallback to Node until each group is native |
| 2 | Projects, files, storage, OKF | lawoss-store | 132 | 20,744 | 92 | 12 | 0 | same on-disk layout; atomic writes; notify |
| 2 | Data service | lawoss-data-service | 170 | 20,591 | 36 | 0 | 0 | axum service |
| 2 | Back office, time capture, firm data | lawoss-backoffice | 84 | 17,360 | 61 | 36 | 0 | schemas from zod JSON Schema |
| 2 | Providers, models, platform, research | lawoss-platform | 71 | 12,930 | 50 | 5 | 0 | HTTP clients (reqwest+rustls) |
| 2 | Views, reviews, scheduling, misc services | lawoss-services | 70 | 11,380 | 55 | 17 | 0 | port per route group |
| 2 | Sessions, assistant, events | lawoss-sessions | 63 | 8,793 | 50 | 1 | 0 | SSE relay; queue semantics tested e2e |
| 2 | Engine supervisor (opencode) | lawoss-engine | 69 | 8,363 | 87 | 0 | 0 | spawn/health/restart; config generation |
| 2 | Skills, plugins, marketplace | lawoss-skills | 46 | 8,207 | 32 | 7 | 0 | package format unchanged |
| 2 | Documents, OCR, PDF, Office | lawoss-documents | 54 | 8,089 | 40 | 4 | 0 | pdf/ocr via native libs; napi-rs if needed |
| 2 | Orchestrator CLI | lawoss-cli | 6 | 6,437 | 3 | 0 | 0 | clap + ratatui |
| 2 | MCP and connectors | lawoss-connectors | 40 | 5,054 | 33 | 0 | 0 | rmcp crate; OAuth |
| 2 | LAWOSS domain (other) | lawoss-domain | 19 | 1,274 | 21 | 0 | 0 | review individually |
| 2 | Server (unclassified) | lawoss-services | 12 | 979 | 56 | 0 | 0 | classify |
| 3 | Desktop shell (Electron main/preload) | lawoss-desktop (Tauri 2) | 111 | 20,736 | 115 | 0 | 61 | IPC → Tauri commands + window.* shim |
| 3 | Desktop audio capture | lawoss-audio (cpal) | 35 | 8,233 | 0 | 0 | 3 | native capture; ScreenCaptureKit on macOS |
| 3 | Desktop browser bridge | lawoss-desktop | 15 | 4,253 | 0 | 0 | 0 | Tauri plugin |
| 4 | Agent sandbox, browser automation | lawoss-sandbox | 34 | 3,282 | 30 | 0 | 0 | capability sandbox; separate ADR |
| — | UI (React, Word task pane) | — (stays TypeScript) | 1578 | 299,151 | 0 | 0 | 0 | keep; served by Tauri webview |
| — | Shared UI/types packages | — (stays TypeScript); types via ts-rs | 127 | 16,527 | 6 | 0 | 0 | generate TS types from Rust |
| — | Engine plugins (run inside opencode) | — (stays TypeScript) | 100 | 12,956 | 89 | 0 | 0 | keep; opencode plugin API is JS |
| — | Engine release tooling | — (build tooling) | 8 | 755 | 6 | 0 | 0 | keep |
| | **Total** | | 3071 | 535,250 | 1013 | 671 | 64 | **to port: 205,861 lines** |

The React UI (≈299 k lines), the opencode engine plugins and the shared UI packages **stay TypeScript**: Tauri hosts the
same UI build, and opencode loads JS plugins. Rust types are exported to TS with `ts-rs` so the UI keeps its contracts.

## 2. Cut-over architecture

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

### Phase 1: pure domain logic (TS stays authoritative)
| WP | Package | Source | Proof |
|---|---|---|---|
| 1.1 ✅ | Deadline engine (DE/EW/US) + WASM in the server, `LAWOSS_RUST_DEADLINES` | `calendar/deadline-rules.ts` | 175 980-case parity, 0 differences |
| 1.2 ✅ | CZ/SK deadline calculation, rule gate, fingerprints (`lawoss-deadlines-czsk`) | `lawoss/deadlines/{compute,rules,hash}.ts` | 100 000 cases + 3 000 collation probes identical (`parity/czsk.ts`); legal sources verified ([report](legal/2026-12-27-overeni-czsk-lhut.md)); wired via WASM in `deadlines/service.ts` (`LAWOSS_RUST_DEADLINES`) |
| 1.3 | Core utilities: jsonc, frontmatter, canonical paths, text merge, line diff, hashes | `(root)` utilities, `wiki/line-diff` | property tests (proptest) + corpus parity |
| 1.4 | Governance: approvals, remembered approvals, audit hash chain, AI-governance policy evaluation | `audit*`, `approvals*`, `ai-governance*`, `org-policy*` | replay of recorded ledgers; identical hashes |
| 1.5 | ISDS (datové schránky) SOAP client | `lawoss/datove-schranky`, `packages/isds` | recorded SOAP fixtures; no live sending in tests |
| 1.6 | Schema bridge: zod → JSON Schema → Rust (`typify`), Rust → TS (`ts-rs`) | `*schema.ts` | generated types compile on both sides; CI drift check |

### Phase 2: server (front is in place; move route groups behind it)
| WP | Package | Routes / scope | Proof |
|---|---|---|---|
| 2.0 ✅ | `lawoss-server` front, streamed proxy, health | all (proxy) | 69/69 GET identical, SSE live |
| 2.1 ✅ | Auth: bearer/host tokens, scopes, CORS, native OPTIONS (`lawoss-auth`) | every route | 52 auth decisions + 8 CORS/OPTIONS cases identical to Node (`parity/auth.sh`) |
| 2.2 🔨 | Store: projects, files, storage paths, atomic writes, watcher. **Done:** path boundary, viewer guard, root selection (`lawoss-store`, 50 000 cases identical, `parity/store.ts`); atomic writes + per-file locks (`lawoss-store::write`: file-session write, `PUT /files/content`, `writeConditionalText`; scripted sessions of 10 000 ops leave byte-identical trees, `parity/store-write.ts`). **Open:** project store, watcher, Windows path rules, native routes | `/workspace/:id/files…`, project routes | byte-identical files on disk after scripted sessions |
| 2.3 | Calendar + deadlines routes natively | `/workspace/:id/calendar…` | Node vs. Rust route parity |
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

Native auth needs the tokens (CLI `--token/--host-token`, `LEGALWORK_TOKEN`/`LEGALWORK_HOST_TOKEN`, or `server.json`).
Without them the front defers every authenticated route to Node. Engine/wiki agent tokens and Office `office_…` tokens always
defer to Node until the wiki-agent runtime (WP 2.6) and the Office connection (WP 2.9) are ported.

Everything else is proxied to Node.

## 6. Resume here

1. `cd lawoss/rust && cargo test --workspace && ./parity/run.sh 6` (deadlines) and `./parity/server-front.sh` (front).
2. Open the first unchecked work package above; the log at the end of `PLAN.md` says what happened last.

## Findings from WP 2.2 (TS behaviour, reproduced for parity unless noted)

- **F-2.2-1 (revision collision):** `fileRevision` is `floor(mtimeMs):size`. `statWithAdvancedMtime` only advances
  the mtime when it did not grow at all, so a same-size rewrite within one millisecond keeps the same revision and
  an `If-Match` client can miss it. **Confirmed on Linux CI (2026-12-28):** two writers holding the same revision both succeeded one after the other under the lock → lost update. Proposed fix (needs a decision, changes the revision format or the advance rule):
  advance to `floor(before)+1` whenever `floor(after) <= floor(before)`. Rust reproduces TS until decided.
- **F-2.2-2 (temp file leak):** the file-session write in `routes/files.ts` has no `finally { rm(tmp) }`; when `rename`
  fails (e.g. the target is a directory, `EISDIR`) a `*.tmp-<uuid>` file stays in the matter folder. `PUT /files/content`
  and `writeConditionalText` clean up. **Rust always cleans up** (deliberate divergence; the tree parity ignores TS temp
  leftovers and fails if Rust leaves any).
- **Durability:** Rust `fsync`s the temporary file before `rename`; TS does not. Same bytes on disk, safer on power loss.
- **Not yet ported:** `okf.config` BOM/UTF-16 decoding in the conditional-write comparison (Rust compares UTF-8 text).
