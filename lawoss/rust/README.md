# LAWOSS Rust core

Cargo workspace for the gradual move of LAWOSS to Rust. The plan, its phases, and the work log are in
[`docs/rust/PLAN.md`](../../docs/rust/PLAN.md).

| Crate | Ports | Status |
|---|---|---|
| `lawoss-dates` | `apps/server/src/calendar/dates.ts` (days, Easter, weekdays, zoned instants) | done |
| `lawoss-deadlines` | `apps/server/src/calendar/deadline-rules.ts` v2026.10.04.1 | done, parity-verified, not wired in yet |

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
./parity/run.sh 30      # ~176k cases, TS oracle vs Rust; must print PARITY OK
```
