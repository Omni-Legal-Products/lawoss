// LAWOSS: Chevron7 (github.com/originalmagneto/chevron7), a separate native
// macOS signing app by the same author. The presence check reads only
// `Contents/Info.plist`; the API v1 helper runner below is the single place
// that spawns the bundled `chevron7` helper, always with literal argv.
import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";

const HELPER = "Contents/Helpers/chevron7";
const DEFAULT_TIMEOUT = 120_000;
const DEFAULT_MAX_OUTPUT = 4 * 1024 * 1024;

export const CHEVRON7_BUNDLE_ID = "app.slovensko.chevron7";
// Pin the Developer ID team for both the signing handoff and the inspection helper.
export const CHEVRON7_REQUIREMENT = '=identifier "app.slovensko.chevron7" and anchor apple generic and certificate leaf[subject.OU] = "Q7AU96CW7H"';

const XML_BUNDLE_ID = /<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/;

/**
 * True when an Info.plist declares the Chevron7 bundle identifier. XML plists
 * are matched on the `CFBundleIdentifier` key. Binary plists (bplist00) store
 * an ASCII string of 15 or more bytes as 0x5F, an int marker 0x10, a one-byte
 * length and the bytes, so that exact object is matched instead of running
 * `plutil`; a longer identifier with the same prefix has a different length.
 */
const BPLIST_BUNDLE_ID = Buffer.concat([
  Buffer.from([0x5f, 0x10, CHEVRON7_BUNDLE_ID.length]),
  Buffer.from(CHEVRON7_BUNDLE_ID, "latin1"),
]);

export function plistDeclaresChevron7(buffer) {
  if (buffer.subarray(0, 6).toString("latin1") === "bplist") {
    return buffer.includes(BPLIST_BUNDLE_ID);
  }
  const match = XML_BUNDLE_ID.exec(buffer.toString("utf8"));
  return match?.[1] === CHEVRON7_BUNDLE_ID;
}

async function listAppBundles(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".app"))
      .map((entry) => path.join(root, entry.name))
      // The usual bundle name first, then any renamed copy.
      .sort((a, b) => Number(path.basename(b) === "Chevron7.app") - Number(path.basename(a) === "Chevron7.app"));
  } catch {
    return [];
  }
}

/** Scans the top level of `roots` for an app bundle with the Chevron7 bundle id. */
export async function findChevron7App({ platform, roots }) {
  if (platform !== "darwin") return { installed: false };
  for (const root of roots) {
    for (const bundle of await listAppBundles(root)) {
      try {
        if (plistDeclaresChevron7(await readFile(path.join(bundle, "Contents", "Info.plist")))) {
          return { installed: true };
        }
      } catch {
        // Unreadable or missing Info.plist: not Chevron7, keep looking.
      }
    }
  }
  return { installed: false };
}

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
