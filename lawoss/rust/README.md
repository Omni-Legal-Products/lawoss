# LAWOSS Rust core

Cargo workspace for the gradual move of LAWOSS to Rust. The plan, its phases, and the work log are in
[`docs/rust/PLAN.md`](../../docs/rust/PLAN.md).

| Crate | Ports | Status |
|---|---|---|
| `lawoss-dates` | `apps/server/src/calendar/dates.ts` (days, Easter, weekdays, zoned instants) | done |
| `lawoss-deadlines` | `apps/server/src/calendar/deadline-rules.ts` v2026.10.04.1 | verified Wasm adapter, off in the regular app |
| `lawoss-deadlines-czsk`, `lawoss-deadlines-wasm` | CZ/SK calculations, portable ABI | shared validated module, TS oracle in shadow |
| `lawoss-server`, `lawoss-auth` | loopback front, native probes and CORS | [native route ledger](../../docs/rust/PORTING.md#5-route-ledger-served-natively-by-rust) |
| `lawoss-store` | POSIX path and write primitives | parity only, storage requests still handled in TS |

From the repository root install the locked server dependencies and prepare the pinned engine for live parity. Run the remaining commands from this directory. Use [the OCR guide](../ocr/README.md) for the separate layout kernel and packaged measurements.

```sh
pnpm install --frozen-lockfile --filter legalwork-server...
pnpm engine:prepare
cd lawoss/rust
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
./parity/run.sh 30      # ~176k cases, TS oracle vs Rust; must print PARITY OK
./parity/auth.sh
./parity/server-front.sh
python3 scripts/inventory.py --check
```

## Test the independent macOS arm64 package

Use a prepared development checkout with Node 24.22.1, pnpm 11.4.0, Bun 1.4.4 and the workspace Rust toolchain. Pin Bun in PATH. Check the synthetic dataset against [the pinned archive digest](../../SYNTHETIC_DATA.md) and set `DATASET` to the extracted `LAWOSS-SK-synthetic-v1` directory. Only a disposable profile with the mock keychain is supported for these checks.

```sh
# From the repository root
node lawoss/rust/scripts/build-rust-app.mjs
BUNDLE="apps/desktop/dist-electron/mac-arm64/LAWOSS Rust.app"
codesign --verify --deep --strict "$BUNDLE"
OPENCODE_DISABLE_FILEWATCHER=1 node apps/desktop/scripts/check-packaged-security.mjs "$BUNDLE"
node lawoss/rust/scripts/renderer-smoke.mjs "$BUNDLE" "$DATASET"
```

The packaged security script launches a separate engine directly, so the command gives it the same watcher option as the test bundle. The renderer test serves the bundle's own UI assets over loopback with an observer. It checks the active desktop connection, authenticated workspace reads and live SSE, terminates just its own proxy, verifies the Node fallback and requests an ordinary restart. It fails on a stale boot connection or forced cleanup. Reopen event streams after endpoint changes. An interrupted HTTP request is never replayed automatically.

Use the [memory scenarios](../ocr/README.md#packaged-desktop-measurement) with `--rust-front` to require both native and proxied requests and the Rust process footprint. The app defaults to the server's live file notifications and bounded polling of active project configuration on this test build. Aggregate changes in skill or plugin fingerprints can lack individual filenames. Set `LAWOSS_RUST_POLL_RELOAD=0` and `OPENCODE_FILEWATCHER_DISABLE=0` to opt back into both native watcher paths. Set `LAWOSS_RUST_FRONT=off` to run the test app without its proxy.
