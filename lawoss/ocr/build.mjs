// The compiler host affects the Wasm bytes. Use the same Linux builder as deadlines.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const image = "rust:1.100.1-slim@sha256:ad7ede69a91f2774ba938f9beeb7971568f056854f269b7be7b27cfb4d72062e";
const pin = readFileSync(new URL("../rust/rust-toolchain.toml", import.meta.url), "utf8");
const version = pin.match(/^channel = "(\d+\.\d+\.\d+)"$/m)?.[1];
assert(version, "Missing Rust toolchain pin");
const target = new URL("../../apps/server/resources/ocr/layout.wasm", import.meta.url);
// The container only sees layout.rs and writes both outputs to its own disposable filesystem.
const bytes = execFileSync("docker", [
  "run", "--rm", "--platform", "linux/amd64", "-i", "-w", "/src", image, "sh", "-ec", `
    cat > layout.rs
    rustup toolchain install ${version} --profile minimal --target wasm32-unknown-unknown --no-self-update >&2
    for name in first second; do
      rustc +${version} --edition=2021 --target=wasm32-unknown-unknown --crate-type=cdylib \\
        -C opt-level=3 -C panic=abort -C strip=symbols -C link-arg=--max-memory=4194304 layout.rs -o "$name.wasm"
    done
    cmp first.wasm second.wasm
    cat first.wasm
  `,
], { input: readFileSync(new URL("layout.rs", import.meta.url)), stdio: ["pipe", "pipe", "inherit"], timeout: 600_000 });
const module = new WebAssembly.Module(bytes);
assert.deepEqual(WebAssembly.Module.imports(module), []);
const { memory } = new WebAssembly.Instance(module).exports;
assert(memory.buffer.byteLength <= 4194304);
assert.throws(() => memory.grow(65 - memory.buffer.byteLength / 65536), RangeError);
console.log("rustc", version, bytes.length, "bytes", createHash("sha256").update(bytes).digest("hex"));
if (process.argv[2] === "--write") writeFileSync(target, bytes);
else assert(bytes.equals(readFileSync(target)), "Checked-in layout.wasm differs from both builds");
