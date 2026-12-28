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

From the repository root install the locked server dependencies and prepare the pinned engine for live parity. Run the remaining commands from this directory.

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
