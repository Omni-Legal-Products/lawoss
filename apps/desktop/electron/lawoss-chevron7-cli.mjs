// LAWOSS: host-side Chevron7 CLI (API v1) for the pre-signing gate of spec 0022
// (lawOSS-like-SK-CZ specs/0022, issue #592). Only the main process calls it; the
// agent and the renderer never pass a path or read helper output. Inspect and
// validate only: nothing here signs, and no outcome is inferred from exit zero alone.
import { realpath, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { CHEVRON7_REQUIREMENT } from "./lawoss-chevron7.mjs";
import { chevron7Session, findChevron7Helper, runChevron7Cli } from "./lawoss-chevron7-helper.mjs";
import { findChevron7Signing, isSigningPdf } from "./lawoss-chevron7-signing.mjs";

export { CHEVRON7_REQUIREMENT, chevron7Session, findChevron7Helper, runChevron7Cli };

const exec = promisify(execFile);
// API v1 exit codes that are a refusal or a failure of the call itself.
const EXIT_STATUS = { 2: "refused", 3: "unavailable", 4: "busy", 6: "timeout", 7: "file-error", 8: "failed", 9: "failed" };

const inside = (root, file) => file.startsWith(`${root}${path.sep}`);

/** An absolute PDF inside the client root, also after resolving links; null otherwise. */
export async function resolveClientPdf(file, clientRoot) {
  if (typeof file !== "string" || typeof clientRoot !== "string" || !path.isAbsolute(file) || !path.isAbsolute(clientRoot)) return null;
  try {
    const root = await realpath(clientRoot);
    if (!(await stat(root)).isDirectory()) return null;
    const resolved = await realpath(file);
    if (!inside(root, resolved) || !await isSigningPdf(resolved)) return null;
    return { file: resolved, root };
  } catch { return null; }
}

const count = value => (Number.isInteger(value) && value >= 0 ? value : null);
const isRecord = value => typeof value === "object" && value !== null && !Array.isArray(value);

/** Maps a call outcome to an error status, or null when the envelope carries a result. */
function callFailure(response, allowed) {
  if (response.reason === "timeout") return { status: "timeout" };
  if (!response.envelope) return { status: "failed" };
  if (!allowed.includes(response.code)) return { status: EXIT_STATUS[response.code] ?? "failed" };
  if (!response.envelope.ok || !isRecord(response.envelope.result)) return { status: "failed" };
  return null;
}

function inspectResult(response) {
  const failed = callFailure(response, [0]);
  if (failed) return failed;
  const { validationState, signatureCount, unverifiedDocumentCount } = response.envelope.result;
  const signatures = count(signatureCount);
  const unverified = count(unverifiedDocumentCount);
  if (typeof validationState !== "string" || signatures === null || unverified === null) return { status: "failed" };
  if (validationState === "unsigned" && signatures === 0 && unverified === 0) return { status: "unsigned" };
  // Anything not provably unsigned counts as signed: the gate must not edit or merge it.
  return { status: "signed", signatureCount: signatures, unverifiedDocumentCount: unverified };
}

function validateResult(response) {
  const failed = callFailure(response, [0, 10]);
  if (failed) return failed;
  const { validationState, signatureCount } = response.envelope.result;
  const signatures = count(signatureCount);
  if (typeof validationState !== "string" || signatures === null) return { status: "failed" };
  const fullyValid = response.code === 0;
  // Exit 0 promises a fully valid result; a state that disagrees is not trusted.
  if (fullyValid !== (validationState === "valid")) return { status: "failed" };
  return { status: "validated", validationState, fullyValid, signatureCount: signatures };
}

/**
 * @param {{ platform?: string, roots?: string[] }} options
 * @param {{ find?: () => Promise<{ bundle: string, helper: string } | null>, verify?: (bundle: string) => Promise<unknown>,
 *   run?: typeof runChevron7Cli }} [dependencies]
 */
export function createChevron7Cli(options, dependencies = {}) {
  const find = dependencies.find ?? (async () => {
    if (options.platform !== "darwin") return null;
    const installation = await findChevron7Signing({ platform: options.platform, roots: options.roots ?? [] });
    const helper = installation && await findChevron7Helper(installation.bundle);
    return helper ? { bundle: installation.bundle, helper } : null;
  });
  const verify = dependencies.verify ?? (bundle => exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R", CHEVRON7_REQUIREMENT, bundle], { timeout: 15_000, maxBuffer: 4096 }));
  const run = dependencies.run ?? runChevron7Cli;
  let busy = false;
  let disposed = false;
  let controller;

  async function call(command, file, clientRoot, interpret) {
    if (disposed) return { status: "unavailable" };
    if (busy) return { status: "busy" };
    busy = true;
    controller = new AbortController();
    try {
      const installation = await find();
      if (!installation || disposed) return { status: "unavailable" };
      try { await verify(installation.bundle); } catch { return { status: "unavailable" }; }
      if (disposed) return { status: "unavailable" };
      // Resolve right before the spawn to keep the check-to-use window short; the helper's --root is the second layer.
      const target = await resolveClientPdf(file, clientRoot);
      if (!target) return { status: "invalid-file" };
      if (disposed) return { status: "unavailable" };
      const args = ["--session", chevron7Session(target.root), command, target.file, "--root", target.root, "--json"];
      return interpret(await run(installation.helper, args, { signal: controller.signal }));
    } catch { return { status: "failed" }; }
    finally { busy = false; controller = undefined; }
  }

  return {
    /** Structural inspection: `unsigned` only when Chevron7 reports no signature and no unverified document. */
    inspect: (file, clientRoot) => call("inspect", file, clientRoot, inspectResult),
    /** Trusted validation of a signed output; exit 10 is a completed, not fully valid, validation. */
    validate: (file, clientRoot) => call("validate", file, clientRoot, validateResult),
    dispose() { disposed = true; controller?.abort(); },
  };
}
