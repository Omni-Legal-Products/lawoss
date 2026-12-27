#!/usr/bin/env bash
# Usage: lawoss/rust/parity/run.sh [cases-per-day]   (default 6 → ~35k cases)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$here/../../.." && pwd)"
work="$repo/.work/rust-parity"
mkdir -p "$work/src/calendar"
cp "$repo/apps/server/src/errors.ts" "$work/src/"
cp "$repo/apps/server/src/types.ts" "$work/src/" 2>/dev/null || true
cp "$repo/apps/server/src/calendar/"{dates.ts,deadline-rules.ts} "$work/src/calendar/"
cp "$here/deadlines.ts" "$work/"
[ -d "$work/node_modules/zod" ] || (cd "$work" && echo '{"private":true}' > package.json && bun add zod@^4.6.7 >/dev/null)
(cd "$repo/lawoss/rust" && cargo build --release -q --bin deadlines-jsonl)
cd "$work" && bun deadlines.ts "$repo/lawoss/rust/target/release/deadlines-jsonl" "${1:-6}"
