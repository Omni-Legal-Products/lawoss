// LAWOSS Rust test variant (docs/rust/PLAN.md). Imported first by main.mjs. Active only in a build
// whose package.json has `"lawossVariant": "rust"` (set by lawoss/rust/scripts/build-rust-app.mjs).
// The variant is a separate app: own identifier, userData, Keychain name, projects folder and
// sandboxed engine home (the dev-mode isolation, see runtime.mjs), no deep-link registration.
// It enables the Rust deadline engines in shadow mode and puts the Rust HTTP front in front of
// the Node server; any front failure falls back to talking to Node directly.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
function readVariant() {
  try { return JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8")).lawossVariant ?? null; }
  catch { return null; }
}
export const LAWOSS_VARIANT = readVariant();
export const isRustVariant = LAWOSS_VARIANT === "rust";

if (isRustVariant) {
  process.env.LEGALWORK_ELECTRON_APP_IDENTIFIER ||= "app.lawoss.desktop.rust";
  process.env.LEGALWORK_ELECTRON_APP_NAME ||= "LAWOSS Rust";
  // Same isolation the dev build uses: HOME/XDG for the engine under userData, "LegalWork Dev" projects.
  process.env.LEGALWORK_DEV_MODE = "1";
  process.env.LAWOSS_RUST_DEADLINES ||= "shadow";
}

let front = null;
const freePort = () => new Promise((resolve, reject) => {
  const s = createServer(); s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const address = s.address(); const port = typeof address === "object" && address ? address.port : 0; s.close(() => resolve(port)); });
});

function frontBinary(resourcesPath) {
  const p = path.join(resourcesPath ?? "", "rust", process.platform === "win32" ? "lawoss-server.exe" : "lawoss-server");
  return existsSync(p) ? p : null;
}

let reservedPort = null;
/** Reserve the front port before the Node server starts (call and await early). */
export async function reserveRustFrontPort() {
  if (isRustVariant && process.env.LAWOSS_RUST_FRONT !== "off" && reservedPort === null) reservedPort = await freePort();
  return reservedPort;
}

/**
 * Synchronous hook for `publishServerConnection`: spawns the front for the Node URL that was just
 * published and replaces the published URL at once, so no client ever caches the Node address.
 * Health is checked afterwards; on failure the state falls back to Node.
 */
/**
 * @param {Record<string, any>} state legalworkServerState from runtime.mjs
 * @param {{ resourcesPath?: string, log?: Pick<Console, "info" | "warn"> }} [options]
 */
export function attachRustFront(state, { resourcesPath, log = console } = {}) {
  if (!isRustVariant || process.env.LAWOSS_RUST_FRONT === "off") return null;
  const bin = frontBinary(resourcesPath);
  const upstream = state.baseUrl;
  if (!bin || !upstream || reservedPort === null) { log.warn?.("[lawoss-rust] front unavailable (binary or port); Node stays direct"); return null; }
  if (front) { front.removeAllListeners("exit"); front.kill(); front = null; }
  const port = reservedPort;
  const args = ["--listen", `127.0.0.1:${port}`, "--upstream", upstream];
  if (state.clientToken) args.push("--token", state.clientToken);
  if (state.hostToken) args.push("--host-token", state.hostToken);
  const child = spawn(bin, args, { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, RUST_LOG: process.env.RUST_LOG || "info" } });
  front = child;
  const url = `http://127.0.0.1:${port}`;
  const nodePort = state.port;
  const fallback = (why) => {
    log.warn?.(`[lawoss-rust] ${why}; falling back to Node ${upstream}`);
    if (state.baseUrl === url) { state.baseUrl = upstream; state.port = nodePort; state.rustFront = null; }
  };
  state.baseUrl = url; state.port = port; state.rustFront = { url, upstream, pid: child.pid };
  child.once("exit", code => { if (front === child) front = null; fallback(`front exited (${code})`); });
  void (async () => {
    for (let i = 0; i < 50; i++) {
      if (child.exitCode !== null) return;
      try { if ((await fetch(`${url}/lawoss/rust/health`)).ok) { log.info?.(`[lawoss-rust] front ${url} -> ${upstream}`); return; } } catch { /* starting */ }
      await new Promise(r => setTimeout(r, 100));
    }
    child.kill();
  })();
  return url;
}

export function stopRustFront() { if (front) { front.removeAllListeners("exit"); front.kill(); front = null; } }
