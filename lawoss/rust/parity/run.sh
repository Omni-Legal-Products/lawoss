#!/usr/bin/env bash
# Usage: lawoss/rust/parity/run.sh [cases-per-day]   (default 6 → ~35k cases)
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --locked --release -q --bin deadlines-jsonl
bun parity/deadlines.ts "$PWD/target/release/deadlines-jsonl" "${1:-6}"
