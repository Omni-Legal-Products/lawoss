// The installed Chevron7 app owns certificate selection, the signing panel and PIN entry.
// Only the workspace identity and selected relative file path come from the renderer.
// LAWOSS hands the chosen PDF to the bundled API v1 helper as `sign-files` (the same
// request Chevron7's Finder Quick Action sends since Chevron7 1.36), scoped to the client root.
import { realpath, stat, open } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { CHEVRON7_BUNDLE_ID, CHEVRON7_REQUIREMENT, findChevron7App } from "./lawoss-chevron7.mjs";
import { chevron7Session, findChevron7Helper, runChevron7Cli } from "./lawoss-chevron7-helper.mjs";
import { resolveProjectFolder } from "./project-file-copy.mjs";

const exec = promisify(execFile);
const pdfHeader = Buffer.from("%PDF-");
// Chevron7 waits up to 900 s for the person's confirmation; keep a short margin for its own cancel.
const SIGN_TIMEOUT = 930_000;

export async function findChevron7Signing({ platform, arch = process.arch, roots }) {
  if (platform !== "darwin") return null;
  for (const root of roots) {
    const bundle = path.join(root, "Chevron7.app");
    try {
      const plist = path.join(bundle, "Contents/Info.plist");
      const { stdout: identity } = await exec("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist], { timeout: 3000, maxBuffer: 4096 });
      if (identity.trim() !== CHEVRON7_BUNDLE_ID) continue;
      const { stdout } = await exec("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist], { timeout: 3000, maxBuffer: 4096 });
      const version = /^\d+(?:\.\d+){1,3}$/.test(stdout.trim()) ? stdout.trim() : undefined;
      const helper = await findChevron7Helper(bundle);
      return { bundle, helper: helper ?? undefined, version, available: arch === "arm64" && Boolean(helper) };
    } catch { /* Absent or unsupported installed version. */ }
  }
  return null;
}

export async function isSigningPdf(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== ".pdf") return false;
  const info = await stat(file);
  if (!info.isFile() || info.size < 5) return false;
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(5);
    await handle.read(header, 0, 5, 0);
    return header.equals(pdfHeader);
  } finally { await handle.close(); }
}

const isRecord = value => typeof value === "object" && value !== null && !Array.isArray(value);

/** The delivered sibling of `file`, as a name inside `root`, or undefined when the job does not name one there. */
function signedOutput(job, file, root) {
  const files = Array.isArray(job?.result?.files) ? job.result.files : Array.isArray(job?.files) ? job.files : [];
  const entry = files.find(item => isRecord(item) && item.state === "signed" && typeof item.output === "string" && path.isAbsolute(item.output) &&
    (typeof item.file !== "string" || item.file === file));
  if (!entry) return undefined;
  const local = path.relative(root, entry.output);
  return local && !local.startsWith("..") && !path.isAbsolute(local) && path.dirname(local) === path.dirname(path.relative(root, file))
    ? local.split(path.sep).join("/") : undefined;
}

/**
 * Maps one waited `sign-files` call to the renderer status. Only a completed job that names
 * a signed file counts as signed; an uncertain outcome is never reported as a failure that
 * invites a blind retry.
 */
export function signFilesResult(response, file, root) {
  if (response.reason === "timeout") return { status: "interrupted" };
  if (response.reason === "spawn") return { status: "unavailable" };
  const { code, envelope } = response;
  if (!envelope) return { status: "interrupted" };
  const job = isRecord(envelope.result) ? envelope.result : undefined;
  if (code === 0 && envelope.ok && job?.state === "completed") {
    const output = signedOutput(job, file, root);
    return output ? { status: "signed", output } : { status: "returned" };
  }
  if (code === 5 || job?.state === "cancelled") return { status: "cancelled" };
  if (code === 3) return { status: "unavailable" };
  if (code === 4) return { status: "busy" };
  if (code === 2 || code === 7) return { status: "invalid-file" };
  if (code === 8 || code === 11 || job?.state === "failed") return { status: "failed" };
  return { status: "interrupted" };
}

/**
 * Asks the installed app to sign one PDF next to its source after the person confirms in Chevron7.
 * @param {string} helper
 * @param {string} file
 * @param {string} root
 * @param {{ timeout?: number, signal?: AbortSignal, run?: typeof runChevron7Cli }} [options]
 */
export async function runChevron7SignFiles(helper, file, root, { timeout = SIGN_TIMEOUT, signal, run = runChevron7Cli } = {}) {
  const args = ["--session", chevron7Session(root), "sign-files", file, "--root", root, "--json"];
  return signFilesResult(await run(helper, args, { timeout, signal }), file, root);
}

/** The window route owns the current project. Unscoped session windows use the host selection. */
export function currentSigningWorkspace(request, windowUrl, state, server) {
  if (typeof request?.workspaceId !== "string" || !request.workspaceId || !server?.running ||
      typeof server.baseUrl !== "string" || request.serverUrl !== server.baseUrl.replace(/\/+$/, "")) return null;
  const endpoint = new URL(server.baseUrl);
  if (!["http:", "https:"].includes(endpoint.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) return null;
  const url = new URL(windowUrl);
  const route = url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname;
  const match = /^\/workspace\/([^/?#]+)(?:[/?#]|$)/.exec(route);
  const id = match ? decodeURIComponent(match[1]) : /^\/(?:session|home)(?:[/?#]|$)/.test(route) ? state.selectedId : null;
  if (id !== request.workspaceId || state.workspaces.some(item => item.id === id && item.workspaceType === "remote")) return null;
  return id;
}

/** Resolve the live preview server's root and reject conflicting native registrations. */
export async function signingWorkspaceRoot(request, windowUrl, state, server) {
  if (!windowUrl) return null;
  const id = currentSigningWorkspace(request, windowUrl, state, server);
  if (!id) return null;
  const root = await realpath(await resolveProjectFolder(id, [], server));
  const registered = state.workspaces.find(item => item.id === id);
  if (registered && await realpath(registered.path) !== root) return null;
  return root;
}

export async function selectedPdf(root, relativePath) {
  if (typeof root !== "string" || !path.isAbsolute(root) || typeof relativePath !== "string" ||
      relativePath.length > 4096 || path.extname(relativePath).toLowerCase() !== ".pdf" ||
      /[\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(relativePath) || /^[a-z][a-z\d+.-]*:/i.test(relativePath) ||
      relativePath.split("/").some(part => !part || part === "." || part === "..")) return null;
  try {
    const directory = await realpath(root);
    const file = await realpath(path.join(directory, relativePath));
    const local = path.relative(directory, file);
    if (!local || local === ".." || local.startsWith(`..${path.sep}`) || path.isAbsolute(local) || !await isSigningPdf(file)) return null;
    const info = await stat(file, { bigint: true });
    return { file, identity: [info.dev, info.ino, info.size, info.ctimeNs].join("/") };
  } catch { return null; }
}

export function createChevron7Signing(options, dependencies = {}) {
  const find = dependencies.find ?? (() => findChevron7Signing(options));
  const verify = dependencies.verify ?? (bundle => exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R", CHEVRON7_REQUIREMENT, bundle], { timeout: 15_000, maxBuffer: 4096 }));
  const run = dependencies.run ?? runChevron7SignFiles;
  let busy = false;
  let controller;
  let disposed = false;
  return {
    async status() {
      const installation = await find();
      // `helper` is the bundled MCP/CLI executable inside the installed app; a path, not a secret.
      return installation ? { installed: true, version: installation.version, signingAvailable: installation.available,
        ...(installation.helper ? { helper: installation.helper } : {}) }
        : { ...await findChevron7App(options), signingAvailable: false };
    },
    async sign({ relativePath, resolveWorkspace, confirmFile }) {
      if (disposed) return { status: "unavailable" };
      if (busy) return { status: "busy" };
      busy = true;
      controller = new AbortController();
      try {
        const installation = await find();
        if (!installation?.available || disposed) return { status: "unavailable" };
        const root = await resolveWorkspace();
        const selected = await selectedPdf(root, relativePath);
        if (!selected) return { status: "invalid-file" };
        if (disposed || !await confirmFile(selected.file)) return { status: "cancelled" };
        try { await verify(installation.bundle); } catch (error) {
          // codesign exits 3 when the bundle is intact but signed by a team outside CHEVRON7_REQUIREMENT.
          return { status: error?.code === 3 ? "untrusted" : "failed" };
        }
        const current = await selectedPdf(await resolveWorkspace(), relativePath);
        if (!current || current.file !== selected.file || current.identity !== selected.identity) return { status: "invalid-file" };
        if (disposed) return { status: "cancelled" };
        return await run(installation.helper, current.file, await realpath(root), { signal: controller.signal });
      } catch { return { status: "failed" }; }
      finally { busy = false; controller = undefined; }
    },
    dispose() { disposed = true; controller?.abort(); },
  };
}
