#!/usr/bin/env node
// Builds the separate "LAWOSS Rust" test app (macOS arm64, ad-hoc signed, unpacked .app) from the
// current checkout. It installs side by side with LAWOSS: own bundle ID, data and projects folder.
//   [LAWOSS_RUST_APP_VERSION=0.0.1] node lawoss/rust/scripts/build-rust-app.mjs [--skip-build]
// Output: apps/desktop/dist-electron/mac-arm64/LAWOSS Rust.app
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const desktop = path.join(repo, "apps/desktop");
const YAML = createRequire(path.join(desktop, "package.json"))("yaml");
const run = (cmd, args, cwd = repo, env = {}) => execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });

// The server build regenerates calculator-code.ts, which lawoss-server embeds at compile time
// (`codeHash` of GET …/calendar/rules): build Node first, then Rust, then check both agree.
if (!process.argv.includes("--skip-build")) run("pnpm", ["--filter", "@legalwork/desktop", "build:electron"]);

run("cargo", ["build", "--release", "--locked", "-p", "lawoss-server"], path.join(repo, "lawoss/rust"));
const binary = path.join(repo, "lawoss/rust/target/release/lawoss-server");
const generated = readFileSync(path.join(repo, "apps/server/src/calendar/calculator-code.ts"), "utf8");
const code = JSON.parse(generated.slice(generated.indexOf("= ") + 2, generated.lastIndexOf(";")));
const expected = createHash("sha256").update(code).digest("hex");
const embedded = JSON.parse(execFileSync(binary, ["--print-calendar-rules"], { encoding: "utf8" })).codeHash;
if (embedded !== expected) throw new Error(`lawoss-server embeds a stale calculator-code.ts (${embedded} != ${expected})`);
mkdirSync(path.join(desktop, "resources/rust"), { recursive: true });
copyFileSync(binary, path.join(desktop, "resources/rust/lawoss-server"));

const config = YAML.parse(readFileSync(path.join(desktop, "electron-builder.yml"), "utf8"));
config.productName = "LAWOSS Rust";
config.extraMetadata = { ...(config.extraMetadata ?? {}), lawossVariant: "rust", ...(process.env.LAWOSS_RUST_APP_VERSION ? { version: process.env.LAWOSS_RUST_APP_VERSION } : {}) };
config.publish = null;
config.protocols = [];
config.mac.appId = "app.lawoss.desktop.rust";
config.mac.target = ["dir"];
config.mac.extraResources = [...(config.mac.extraResources ?? []), { from: "resources/rust", to: "rust", filter: ["lawoss-server"] }];
config.mac.binaries = [...(config.mac.binaries ?? []), "Contents/Resources/rust/lawoss-server"];
const out = path.join(desktop, "electron-builder.rust.generated.yml");
writeFileSync(out, YAML.stringify(config));
run("pnpm", ["exec", "electron-builder", "--config", path.basename(out), "-c.mac.identity=-", "--mac", "--arm64", "--dir", "--publish", "never"], desktop, { CSC_IDENTITY_AUTO_DISCOVERY: "false" });
console.log(`built ${path.join(desktop, "dist-electron/mac-arm64/LAWOSS Rust.app")}`);
