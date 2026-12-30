# Layout resize

The existing local OCR layout worker calls this single-threaded module after
validating and decoding a page. A normal build ships the checked-in
`apps/server/resources/ocr/layout.wasm` with that worker. It needs no Rust
toolchain, network access or model download to run the resize checks.

## Reproduce from the repository root

Use Docker and Node 24.22.1. The Linux amd64 builder uses the compiler pinned in
`lawoss/rust/rust-toolchain.toml` and the matching Wasm standard library.
The dependency-free kernel is the only project source sent to the builder.

```sh
node lawoss/ocr/build.mjs
node --test apps/desktop/electron/packaged-ocr.test.mjs
node lawoss/ocr/verify.mjs apps/server/resources/ocr
```

The build script compiles twice with fixed flags, compares both outputs to
the shipped file, checks for zero imports and verifies a 4 MiB memory maximum.
After an intentional change, use `node lawoss/ocr/build.mjs --write`, review the
new digest and size in the output, update the pins in `layout-resize.cjs` and
rerun all three checks. The desktop packaging check runs the same vector
against the installed resources with its bundled Node. A JS fallback fails
that check. No real model runs in this probe.

## Contract

The adapter computes f64 interpolation weights and supplies four source rows
per output row. Each tile fills eight rows of the 800 × 800 planar RGB tensor.
One worker owns one lazy instance. A missing or invalid module selects the
scalar JS implementation. A trap discards the instance and recomputes the
whole tensor in JS. The parent still terminates the worker on cancellation
or idle timeout.

The 4 MiB maximum covers only Wasm linear memory. The host owns the original
RGBA image and the separate 7,680,000-byte output tensor. The pixel digests
in the tests were captured from the pre-change worker at `4467a8e0d`.
Changes to tensor values need separate model and preparation-cache review.

## Packaged desktop measurement

Run from the checkout root with Node 24, a local development package, and
the verified [synthetic SK office](../../SYNTHETIC_DATA.md). Set `APP` to the
packaged executable and `DATASET` to the directory containing
`02_OKF_kancelaria`. Set `MODELS` explicitly to a read-only source directory
containing `det.onnx`, `rec.onnx`, `inference.yml` and `layout/inference.onnx`.
The measurement copies these into a temporary profile, uses the server's model
pins and refuses downloads. Never point it at a live user profile.

```sh
node --test scripts/memory-budget/memory.test.mjs
node scripts/memory-budget/run.mjs --app "$APP" --dataset "$DATASET" \
  --search --ocr-models "$MODELS" --clients 10 --open 4 --budget-mb 2048 \
  --out .work/measure-documents
node scripts/memory-budget/run.mjs --app "$APP" --dataset "$DATASET" \
  --marketplace-repo "$MARKETPLACE" --clients 10 --open 4 --budget-mb 2048 \
  --out .work/measure-marketplace
node scripts/memory-budget/run.mjs --app "$APP" --dataset "$DATASET" \
  --marketplace-repo "$MARKETPLACE" --search --ocr-models "$MODELS" \
  --clients 10 --open 4 --open-every 2 --settle 3 --budget-mb 2048 \
  --out .work/measure-combined
node scripts/memory-budget/run.mjs --app "$APP" --dataset "$DATASET" \
  --marketplace-repo "$MARKETPLACE" --search --ocr-models "$MODELS" --xlsx \
  --clients 10 --open 4 --open-every 2 --settle 3 --budget-mb 2048 \
  --out .work/measure-combined-workbook
node scripts/memory-budget/run.mjs --app "$APP" --dataset "$DATASET" \
  --xlsx --clients 1 --open 1 --open-every 2 --settle 3 --budget-mb 2048 \
  --out .work/measure-workbook
pnpm --filter @legalwork/app exec bun test tests/office-workbook-worker.test.ts scripts/office-workbook.test.ts
```

For the separate macOS Rust test package, build with `node lawoss/rust/scripts/build-rust-app.mjs`, set `APP` to `apps/desktop/dist-electron/mac-arm64/LAWOSS Rust.app/Contents/MacOS/LAWOSS Rust` and add `--rust-front` to each measurement. This requires the native health response and authenticated Node forwarding through that same front. A fallback cannot pass as a Rust run. The runner uses a mock macOS keychain and a disposable project root.

The Marketplace scenarios require a local Marketplace checkout at
`MARKETPLACE` and registry access for its dependencies. Use separate output
directories for baseline and candidate. Each run creates a fresh profile.
Keep raw app logs local. The numeric report in `memory-budget.json` includes
phase counts, the longest observed sample gap, rejected samples and the peak
breakdown. macOS uses the physical footprint counter through a test helper
built with Xcode command line tools. Linux reads PSS from procfs.

On native Windows CI, run `scripts\memory-budget\windows-ci.cmd "%APP%" arm64`
or use `x64` from the repository root in a disposable runner with Node 24,
MSVC, Python and `RUNNER_TEMP`. The wrapper downloads and verifies the pinned
fixtures and models in the runner, then runs four rapid scenarios and one
standard scenario. Only the numeric reports under `%RUNNER_TEMP%\windows-ram`
go into the CI artifact. Keep application logs private.

The helper launches the packaged executable inside a private Windows job.
It reads the job membership before and after each system snapshot and sums
the private working sets of all members, including detached descendants.
Targets are 100 ms normally and 20 ms during OCR, layout, workbook opening
and final settling. A disappearing or newly started process can leave a
partial reading. If a successful job query returns fewer IDs than assigned
processes, the sampler retains the union of both lists and records the
larger ID deficit in `unlisted`. These readings still count toward the upper limit. Each run
requires a live root, complete first and last readings, at least 99% complete
readings and a complete peak strictly below 2,000,000,000 bytes. Read errors,
a missing phase, forced shutdown or a surviving process fail the run.
The report gives the largest gap between complete samples. Shorter spikes
between readings remain possible.

The search check runs ten alternating hit/miss pairs against 1,000 generated
pages after preparation. The layout check forces one local OCR and layout job
on a pinned synthetic image, verifies its persisted evidence, and waits for
both worker processes to exit. Compare the output digests and the per-phase
timings across runs. When the application switches between layout and fast
OCR, it now releases the previous worker first. Consecutive requests to the
same model still share a warm process. Include model startup when comparing
mixed workloads.

The combined run installs the bundle before running search and OCR. Inspect
the process breakdown during layout to see which MCPs were resident. The
explicit client visits follow model exit. On macOS the two ONNX workers
disable the allocator's large-block cache to release freed tensors promptly.
The macOS sampler requests a reading every 100 ms and every 20 ms during
layout, OCR, workbook opening and the settling period after a workbook.
Actual gaps depend on system load.
The cap applies to the whole app across all phases. A passing run covers
sampled instants and the particular workloads selected.

Before the first requested layout detection of a user job, an ongoing
workspace settings reload on the same managed engine can delay preparation
by up to 15 seconds. The check runs outside the MCP admission queue so the
reload can finish and its requests can drain. Only known idle locations are released. A
subsequent request can activate a location again. Chats, interactive work,
sign-ins, recovery and pending requests take precedence. The preparation
allows three seconds for the idle check. Once a release starts, preparation
waits for the engine to finish, up to ten seconds including the idle check,
in addition to any preceding reload wait. Cancellation ends
the wait immediately. A failed check leaves layout available.
The first status read on opening a client can start its connectors. Later
status-bar polls use a resident-only request through the workspace proxy.
When a snapshot is present, an initial event subscription and folder-start
events also request the five catalog endpoints in resident-only mode. With
the location budget enabled, an inactive location returns HTTP 409. This
keeps the previous snapshot and avoids starting the connectors again.
Manual refresh, sign-in, configuration changes and reconnection can still
activate the location.

The workbook scenario starts a synthetic session, opens a 150,000-cell
fixture through the desktop controller, verifies the active editor and
checks the source hash again. The separate save regressions round-trip
150,000 and 200,000 cells in memory on V8. They require Node on PATH.

The combined workbook run opens the sheet after returning to the first
client. The managed server checks for idle locations before serving a raw
XLSX download of at least 1 MiB, including downloads outside the editor.
It revalidates the file and its metadata after the check. The worker keeps
the compressed original and a single baseline grid. It reparses the original
sheet XML at save time. Off-screen workbooks use a smaller canvas until
the editor moves into a visible destination.
