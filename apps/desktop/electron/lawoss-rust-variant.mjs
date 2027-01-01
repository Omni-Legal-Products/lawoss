// Imported first by main.mjs. Only the separately packaged test app opts in.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function readVariant() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  try { return JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8")).lawossVariant ?? null; }
  catch { return null; }
}
export const isRustVariant = readVariant() === "rust";

if (isRustVariant) {
  process.env.LEGALWORK_ELECTRON_APP_IDENTIFIER = "app.lawoss.desktop.rust";
  process.env.LEGALWORK_ELECTRON_APP_NAME = "LAWOSS Rust";
  process.env.LEGALWORK_DEV_MODE = "1"; // Keep engine HOME/XDG under the isolated userData.
  process.env.LAWOSS_RUST_DEADLINES ||= "shadow";
  // CZ/SK deadline workflow on in the test app; unapproved rules give a provisional, non-confirmable date only.
  process.env.LAWOSS_DEADLINE_WORKFLOW ||= "1";
  process.env.LAWOSS_DEADLINE_PREVIEW_UNAPPROVED ||= "1";
  // This macOS test bundle already uses the server's Files and config watchers.
  // Avoid a second recursive FSEvents subscription per managed engine instance.
  // Either documented engine flag can opt back into its own live reload.
  if (process.platform === "darwin") {
    if (process.env.OPENCODE_FILEWATCHER_DISABLE == null) process.env.OPENCODE_DISABLE_FILEWATCHER ??= "1";
    // Reconcile active config fingerprints without blocking restart in FSEventStreamStart.
    process.env.LAWOSS_RUST_POLL_RELOAD ??= "1";
  }
}

export function rustFrontEnabled() {
  return isRustVariant && process.env.LAWOSS_RUST_FRONT !== "off";
}

// The bootstrap gate caches a successful engine start across window reloads.
// The replaceable proxy has a shorter lifetime, so its URL and credentials must
// always come from the same live snapshot, including after a fallback to Node.
export async function rustRuntimeBootstrap(ensureBootstrap, currentServer) {
  const boot = await ensureBootstrap();
  if (!boot?.ok || !boot.legalworkServer) return boot;
  return { ...boot, legalworkServer: await currentServer() };
}

/** @param {import("node:stream").Readable} stream @param {AbortSignal} signal */
function readPort(stream, signal) {
  return new Promise((resolve, reject) => {
    let line = "";
    const abort = () => finish(null);
    const finish = (port) => {
      stream.off("data", receive);
      signal.removeEventListener("abort", abort);
      if (port) resolve(port);
      else reject(new Error("Rust front did not report a port"));
    };
    const receive = (chunk) => {
      if (chunk.length + line.length > 6) return finish(null);
      line += chunk.toString("ascii");
      if (!line.includes("\n")) return;
      const port = Number(line);
      finish(/^\d+\n$/.test(line) && port > 0 && port <= 65535 ? port : null);
    };
    stream.on("data", receive);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function stopChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const force = setTimeout(() => child.kill("SIGKILL"), 500);
    child.once("close", () => { clearTimeout(force); resolve(undefined); });
    child.stdin.end(); // EOF also stops the front if the parent dies unexpectedly.
  });
}

// Non-secret feature switches the native routes read exactly like Node. Without them the
// proxy answered e.g. `deadlines/availability` with `enabled: false` while Node said true.
export const RUST_FRONT_FLAGS = ["LAWOSS_DEADLINE_WORKFLOW", "LAWOSS_EIGENWELT_ACCOUNT", "LAWOSS_EIGENWELT_FIRM_SERVICES"];

export function rustFrontEnv(env = process.env) {
  const out = { RUST_LOG: "warn" };
  for (const key of RUST_FRONT_FLAGS) if (env[key] != null) out[key] = env[key];
  return out;
}

/**
 * One owner per embedded server lifetime. The early listening callback and the
 * final server handle share a single startup. Replaced launches cannot publish.
 * @param {{clientToken: string, hostToken: string}} tokens
 * @param {(connection: {port: number, url: string}) => void} publish
 * @param {{binary?: string, timeoutMs?: number, log?: Pick<Console, "warn" | "info">,
 *   hostState?: {configPath?: string, runtimeDb?: string, firmServices?: boolean}}} [options]
 *   `hostState` lets native routes read the server's registry snapshot and runtime.sqlite (WP 2.2);
 *   without it they defer to Node.
 */
export function createRustFront(tokens, publish, {
  binary = path.join(process.resourcesPath, "rust", process.platform === "win32" ? "lawoss-server.exe" : "lawoss-server"),
  timeoutMs = 5000,
  log = console,
  hostState = {},
} = {}) {
  let active = null;
  let disposed = false;
  const launch = async (attempt, previous) => {
    await previous?.ready;
    await stopChild(previous?.child);
    if (active !== attempt) return;
    const { node, controller } = attempt;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // Only a private inherited pipe carries credentials. Do not copy the
      // desktop environment (including provider secrets) to the proxy.
      const child = spawn(binary, ["--desktop-stdio", "--upstream", node.url], {
        stdio: ["pipe", "pipe", "inherit"], env: rustFrontEnv(), windowsHide: true,
      });
      attempt.child = child;
      const interrupted = () => controller.abort();
      child.on("error", interrupted);
      child.stdin.on("error", interrupted);
      child.stdout.on("error", interrupted);
      child.once("exit", interrupted);
      const ready = readPort(child.stdout, controller.signal);
      child.stdin.write(JSON.stringify({ clientToken: tokens.clientToken, hostToken: tokens.hostToken, ...hostState }) + "\n");
      const port = await ready;
      const url = `http://127.0.0.1:${port}`;
      const health = await fetch(`${url}/lawoss/rust/health`, {
        method: "HEAD", signal: controller.signal, redirect: "error",
      });
      if (!health.ok || health.headers.get("x-lawoss-served-by") !== "rust") throw new Error("Front unavailable");
      controller.signal.throwIfAborted();
      if (active !== attempt) return;
      clearTimeout(timeout);
      child.once("exit", () => {
        if (active !== attempt) return;
        log.warn("[lawoss-rust] front exited, falling back to Node");
        publish(node);
      });
      publish({ port, url });
      log.info(`[lawoss-rust] front ${url} -> ${node.url}`);
    } catch {
      await stopChild(attempt.child);
      if (active === attempt) {
        log.warn("[lawoss-rust] front unavailable, falling back to Node");
        publish(node);
      }
    } finally {
      clearTimeout(timeout);
    }
  };

  return {
    get upstreamPort() { return active?.node.port; },
    connect(node) {
      if (disposed) return;
      if (active?.node.url === node.url) return active.ready;
      const previous = active;
      previous?.controller.abort();
      active = { node, controller: new AbortController(), child: null, ready: null };
      active.ready = launch(active, previous);
      return active.ready;
    },
    async stop() {
      disposed = true;
      const previous = active;
      active = null;
      previous?.controller.abort();
      await previous?.ready;
      await stopChild(previous?.child);
    },
    forceStop() {
      disposed = true;
      const previous = active;
      active = null;
      previous?.controller.abort();
      previous?.child?.kill("SIGKILL");
    },
  };
}
