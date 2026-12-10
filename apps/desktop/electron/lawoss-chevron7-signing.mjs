// The native window authorizes one project PDF. Chevron7 owns the signing panel.
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isSigningPdf } from "./lawoss-chevron7.mjs";
import { resolveProjectFolder } from "./project-file-copy.mjs";
import { createChevron7Cli, findChevron7Signing } from "./lawoss-chevron7-cli.mjs";
import { createChevron7PdfJobs, fingerprintPdf } from "./lawoss-chevron7-pdf-jobs.mjs";

export { findChevron7Signing, isSigningPdf };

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

async function selectedPdf(root, relativePath) {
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
  const cli = createChevron7Cli(options, dependencies);
  const jobs = createChevron7PdfJobs(options.journalDirectory, dependencies);
  const findInstalled = dependencies.findInstalled ?? (() => findChevron7Signing(options));
  let controller;
  let disposed = false;

  async function ready(client, signal) {
    if (!client || options.arch && options.arch !== "arm64") return false;
    const { code, envelope } = await client.run(["status", "--json"], { signal });
    const result = envelope?.ok && envelope.result;
    return code === 0 && result?.ready === true && result.cardOnlySigning === true &&
      result.expectedInputHash === true && result.confirmationRequired === true &&
      Array.isArray(result.formats) && result.formats.includes("pades") &&
      Array.isArray(result.levels) && result.levels.includes("T");
  }

  return {
    async status() {
      if (options.platform !== "darwin" || disposed) return { installed: false, signingAvailable: false };
      const installation = await findInstalled();
      const client = installation && await cli.connect();
      const signingAvailable = await ready(client);
      return { installed: !!installation, version: installation?.version, signingAvailable };
    },
    async sign({ relativePath, resolveWorkspace, confirmFile, confirmUnknown }) {
      if (disposed || options.platform !== "darwin") return { status: "unavailable" };
      if (controller) return { status: "busy" };
      controller = new AbortController();
      const { signal } = controller;
      try {
        const root = await resolveWorkspace();
        const selected = await selectedPdf(root, relativePath);
        if (!selected) return { status: "invalid-file" };
        const client = await cli.connect();
        if (!await ready(client, signal) || signal.aborted) return { status: "unavailable" };
        const approved = await fingerprintPdf(selected.file, root);
        if (!approved) return { status: "invalid-file" };

        const isCurrent = async () => {
          const currentRoot = await resolveWorkspace();
          const current = await selectedPdf(currentRoot, relativePath);
          const hash = current?.identity === selected.identity && current.file === selected.file
            ? await fingerprintPdf(current.file, currentRoot) : null;
          return !signal.aborted && currentRoot === root && hash?.sha256 === approved.sha256;
        };

        return await jobs.sign({
          client, root, file: selected.file, approved, signal, isCurrent, confirmUnknown,
          confirmFile: () => confirmFile(selected.file),
        });
      } catch { return { status: "failed" }; }
      finally { controller = undefined; }
    },
    dispose() { disposed = true; controller?.abort(); cli.dispose(); },
  };
}
