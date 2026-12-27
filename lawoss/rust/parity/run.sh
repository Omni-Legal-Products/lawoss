#!/usr/bin/env bash
# Usage: lawoss/rust/parity/run.sh [cases-per-day]   (default 6 → ~35k cases)
# Compares TS with both the native Rust binary and the shipped WebAssembly module.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$here/../../.." && pwd)"
work="$repo/.work/rust-parity"
mkdir -p "$work/src/calendar"
cp "$repo/apps/server/src/errors.ts" "$work/src/"
cp "$repo/apps/server/src/types.ts" "$work/src/" 2>/dev/null || true
cp "$repo/apps/server/src/calendar/"{dates.ts,deadline-rules.ts} "$work/src/calendar/"
cp "$here/deadlines.ts" "$work/"
mkdir -p "$work/src/lawoss/rust" && cp "$repo/apps/server/src/lawoss/rust/"{deadlines.ts,deadlines-wasm.generated.ts} "$work/src/lawoss/rust/"
[ -d "$work/node_modules/zod" ] || (cd "$work" && echo '{"private":true}' > package.json && bun add zod@^4.6.7 >/dev/null)
(cd "$repo/lawoss/rust" && cargo build --release -q --bin deadlines-jsonl)
cd "$work"
bun deadlines.ts "$repo/lawoss/rust/target/release/deadlines-jsonl" "${1:-6}"
bun deadlines.ts --wasm "${1:-6}"
