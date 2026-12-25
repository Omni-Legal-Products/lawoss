// LAWOSS: the Chevron7 API v1 helper (`Contents/Helpers/chevron7`). This is the
// single place that spawns it, always with literal argv and a minimal environment.
import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";

const HELPER = "Contents/Helpers/chevron7";
const DEFAULT_TIMEOUT = 120_000;
const DEFAULT_MAX_OUTPUT = 4 * 1024 * 1024;

/** One CLI profile per client root, without the folder name (INTEGRATIONS.md: no client names in profiles). */
export function chevron7Session(clientRoot) {
  return `lawoss-${createHash("sha256").update(path.resolve(clientRoot)).digest("hex").slice(0, 24)}`;
}

/** The bundled helper as an executable regular file that stays inside the bundle. */
export async function findChevron7Helper(bundle) {
  const helper = path.join(bundle, HELPER);
  try {
    const canonicalBundle = await realpath(bundle);
    if ((await realpath(helper)) !== path.join(canonicalBundle, HELPER)) return null;
    await access(helper, constants.X_OK);
    return (await stat(helper)).isFile() ? helper : null;
  } catch { return null; }
}

/**
 * Runs the helper with literal argv and a minimal environment. stderr is ignored
 * (it may carry signer identity); stdout is bounded and must be one API v1 envelope.
 * @param {string} helper
 * @param {string[]} args
 * @param {{ timeout?: number, maxOutput?: number, signal?: AbortSignal }} [options]
 */
export function runChevron7Cli(helper, args, { timeout = DEFAULT_TIMEOUT, maxOutput = DEFAULT_MAX_OUTPUT, signal } = {}) {
  return new Promise(resolve => {
    // Own process group, so a timeout also stops descendants that would keep stdout open.
    const child = spawn(helper, args, { shell: false, detached: true, stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME, TMPDIR: process.env.TMPDIR } });
    const chunks = [];
    let size = 0;
    let reason;
    let killTimer;
    const kill = sig => { try { if (child.pid) process.kill(-child.pid, sig); } catch { /* Already gone. */ } };
    const stop = why => {
      if (reason) return;
      reason = why;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), 1500);
    };
    const timer = setTimeout(() => stop("timeout"), timeout);
    const abort = () => stop("timeout");
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on("data", chunk => {
      size += chunk.length;
      if (size > maxOutput) stop("output-limit");
      else chunks.push(chunk);
    });
    const finish = result => {
      clearTimeout(timer);
      // A stopped call leaves no descendants behind.
      if (reason) kill("SIGKILL");
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    child.once("error", () => finish({ code: null, envelope: null, reason: "spawn" }));
    child.once("close", code => {
      if (reason) return finish({ code: null, envelope: null, reason });
      try {
        const envelope = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (envelope?.apiVersion !== 1 || typeof envelope.ok !== "boolean") return finish({ code, envelope: null, reason: "incompatible" });
        finish({ code, envelope });
      } catch { finish({ code, envelope: null, reason: "incompatible" }); }
    });
  });
}
