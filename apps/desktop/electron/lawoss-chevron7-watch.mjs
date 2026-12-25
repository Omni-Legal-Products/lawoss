// LAWOSS spec 89: follow a signing request that the assistant sent to Chevron7. The MCP job lives
// in the assistant's own Chevron7 session, which LAWOSS cannot query, so the host watches for the
// signed copy the request named, inside the open client's folder only, then validates it with the
// Chevron7 CLI and posts one native notification. Read-only: nothing here signs or writes.
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isSigningPdf } from "./lawoss-chevron7-signing.mjs";

const INTERVAL = 2_000;
const TIMEOUT = 15 * 60_000;
const MAX_WATCHES = 4;

const inside = (root, file) => file.startsWith(`${root}${path.sep}`);
const wait = (ms, signal) => new Promise(resolve => {
  if (signal.aborted) return resolve();
  const finish = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", finish);
    resolve();
  };
  const timer = setTimeout(finish, ms);
  signal.addEventListener("abort", finish, { once: true });
});

/** The named output as an absolute PDF path under the client root (it may not exist yet), else null. */
export async function watchTarget(file, clientRoot) {
  if (typeof file !== "string" || typeof clientRoot !== "string" || file.length > 4096 || !path.isAbsolute(file) ||
      !path.isAbsolute(clientRoot) || path.extname(file).toLowerCase() !== ".pdf" || /[\x00-\x1f\x7f]/.test(file)) return null;
  try {
    const root = await realpath(clientRoot);
    const parent = await realpath(path.dirname(path.resolve(file)));
    if (parent !== root && !inside(root, parent)) return null;
    return { root, file: path.join(parent, path.basename(file)) };
  } catch { return null; }
}

/**
 * @param {{ validate: (file: string, root: string) => Promise<{ status: string, fullyValid?: boolean, signatureCount?: number }>,
 *   notify?: (result: object) => void, interval?: number, timeout?: number, now?: () => number }} options
 */
export function createChevron7Watch({ validate, notify = () => {}, interval = INTERVAL, timeout = TIMEOUT, now = Date.now }) {
  const watches = new Map();
  let reserved = 0;
  const controller = new AbortController();

  async function follow(target, signal) {
    const deadline = now() + timeout;
    let previous = null;
    while (!signal.aborted && now() < deadline) {
      try {
        const file = await realpath(target.file);
        const info = await stat(file);
        // A finished copy keeps its size across two looks; a copy still being written does not.
        if (inside(target.root, file) && info.isFile() && previous === info.size && await isSigningPdf(file)) {
          if (signal.aborted) return { status: "cancelled" };
          let validation = await validate(file, target.root);
          // The CLI runs one request at a time; wait for a turn instead of reporting busy.
          for (let tries = 0; validation.status === "busy" && tries < 15 && !signal.aborted; tries++) {
            await wait(interval, signal);
            if (signal.aborted) return { status: "cancelled" };
            validation = await validate(file, target.root);
          }
          if (signal.aborted) return { status: "cancelled" };
          const result = { status: "signed", output: path.relative(target.root, file), validation };
          notify(result);
          return result;
        }
        previous = info.size;
      } catch { previous = null; }
      await wait(interval, signal);
    }
    return { status: signal.aborted ? "cancelled" : "timeout" };
  }

  return {
    /** One watch per file; a repeat call joins the running one. */
    async watch(file, clientRoot) {
      // Reserve the slot before resolving paths, so the limit follows call order, not file-system timing.
      const full = watches.size + reserved >= MAX_WATCHES || controller.signal.aborted;
      if (!full) reserved++;
      let target;
      try { target = await watchTarget(file, clientRoot); } finally { if (!full) reserved--; }
      if (!target) return { status: "invalid-file" };
      const running = watches.get(target.file);
      if (running) return running;
      if (full) return { status: "busy" };
      if (controller.signal.aborted) return { status: "cancelled" };
      const promise = follow(target, controller.signal).finally(() => watches.delete(target.file));
      watches.set(target.file, promise);
      return promise;
    },
    dispose() { controller.abort(); },
  };
}
