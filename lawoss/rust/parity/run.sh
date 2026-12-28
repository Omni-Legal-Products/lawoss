#!/usr/bin/env bash
# Usage: lawoss/rust/parity/run.sh [cases-per-day]   (default 6 → ~35k cases)
# Compares TS with both the native Rust binary and the shipped WebAssembly module.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --locked --release -q --bin deadlines-jsonl
bun parity/deadlines.ts "$PWD/target/release/deadlines-jsonl" "${1:-6}"
bun parity/deadlines.ts --wasm "${1:-6}"
