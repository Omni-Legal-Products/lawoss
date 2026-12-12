import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, realpath, unlink, utimes } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";

const FILE_COPY_CAPABILITY_TTL_MS = 30_000;
const MAX_PENDING_FILE_COPY_CAPABILITIES = 512;
const MAX_FILE_COPY_SOURCES = 256;

function invalidFileSelection() {
  return new Error("Native file selection is invalid or has expired");
}

/**
 * @typedef {{ path: string; dev: number; ino: number; birthtimeMs: number; directory: boolean; size: number; mtimeMs: number }} SelectedSource
 */

/** @param {string} source @returns {Promise<SelectedSource>} */
async function selectedSourceIdentity(source) {
  if (typeof source !== "string" || !path.isAbsolute(source)) throw invalidFileSelection();
  const selected = await lstat(source);
  if (!selected.isFile() && !selected.isDirectory()) throw invalidFileSelection();
  const canonicalPath = await realpath(source);
  const canonical = await lstat(canonicalPath);
  if (selected.dev !== canonical.dev || selected.ino !== canonical.ino || selected.isDirectory() !== canonical.isDirectory()) {
    throw invalidFileSelection();
  }
  return {
    path: canonicalPath,
    dev: canonical.dev,
    ino: canonical.ino,
    birthtimeMs: canonical.birthtimeMs,
    directory: canonical.isDirectory(),
    size: canonical.size,
    mtimeMs: canonical.mtimeMs,
  };
}

/** @param {SelectedSource} selected */
async function revalidateSelectedSource(selected) {
  const current = await lstat(selected.path);
  if ((!current.isFile() && !current.isDirectory()) || current.dev !== selected.dev || current.ino !== selected.ino ||
      current.birthtimeMs !== selected.birthtimeMs || current.isDirectory() !== selected.directory ||
      (!selected.directory && (current.size !== selected.size || current.mtimeMs !== selected.mtimeMs))) {
    throw invalidFileSelection();
  }
}

/**
 * Opaque grants keep raw picker paths inside the isolated preload/main boundary.
 * Each grant is bound to one renderer, destination and canonical source identity.
 * @param {{ now?: () => number; ttlMs?: number; capacity?: number }} [options]
 */
export function createFileCopyCapabilities(options = {}) {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? FILE_COPY_CAPABILITY_TTL_MS;
  const capacity = options.capacity ?? MAX_PENDING_FILE_COPY_CAPABILITIES;
  /** @type {Map<string, { owner: object; expiresAt: number; workspaceId: string; folder: string; sources: SelectedSource[] }>} */
  const pending = new Map();
  const purgeExpired = () => {
    const current = now();
    for (const [capability, grant] of pending) {
      if (grant.expiresAt <= current) pending.delete(capability);
    }
  };

  return {
    /**
     * @param {object} owner
     * @param {{ workspaceId?: unknown; paths?: unknown; folder?: unknown } | null | undefined} request
     */
    async issue(owner, request) {
      const workspaceId = typeof request?.workspaceId === "string" ? request.workspaceId : "";
      const folder = request?.folder === undefined ? "" : request.folder;
      if (!owner || typeof owner !== "object" || !workspaceId || typeof folder !== "string" || path.isAbsolute(folder) ||
          folder.split(/[/\\]/).includes("..") || !Array.isArray(request?.paths) || !request.paths.length ||
          request.paths.length > MAX_FILE_COPY_SOURCES) {
        throw invalidFileSelection();
      }
      /** @type {SelectedSource[]} */
      const sources = [];
      try {
        for (const source of request.paths) sources.push(await selectedSourceIdentity(source));
      } catch {
        throw invalidFileSelection();
      }
      purgeExpired();
      if (pending.size >= capacity) throw new Error("Too many pending native file selections");
      let capability;
      do capability = randomBytes(32).toString("base64url"); while (pending.has(capability));
      pending.set(capability, { owner, expiresAt: now() + ttlMs, workspaceId, folder, sources });
      return capability;
    },

    /** @param {object} owner @param {unknown} capability */
    async consume(owner, capability) {
      const grant = typeof capability === "string" ? pending.get(capability) : undefined;
      if (typeof capability === "string") pending.delete(capability);
      purgeExpired();
      if (!grant || grant.owner !== owner || grant.expiresAt <= now()) throw invalidFileSelection();
      try {
        for (const source of grant.sources) await revalidateSelectedSource(source);
      } catch {
        throw invalidFileSelection();
      }
      return { workspaceId: grant.workspaceId, folder: grant.folder, paths: grant.sources.map((source) => source.path) };
    },
  };
}

/** Resolve only registered local projects, including projects created by the
 * server after desktop startup. Never accept a destination path from renderer.
 * @param {string} workspaceId
 * Accept only the fields needed for a local path; a stale legacy record must
 * still be rejected before a renderer request can reach the filesystem.
 * @param {Array<{ id: string; path: string; contentPath?: string | null; workspaceType?: string }>} desktopWorkspaces
 * @param {Pick<import("@legalwork/types/desktop-ipc").LegalworkServerInfo, "running" | "baseUrl" | "ownerToken" | "clientToken">} server
 */
export async function resolveProjectFolder(workspaceId, desktopWorkspaces, server, role = "content") {
  const desktop = desktopWorkspaces.find((entry) => entry.id === workspaceId);
  if (desktop) {
    if (desktop.workspaceType !== "remote" && desktop.path) return role === "engine" ? desktop.path : desktop.contentPath || desktop.path;
    throw new Error("Local project not found");
  }
  const token = server.ownerToken || server.clientToken;
  if (!server.running || !server.baseUrl || !token) throw new Error("Local project not found");
  const response = await fetch(`${server.baseUrl.replace(/\/+$/, "")}/workspaces`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Local project lookup failed");
  const list = await response.json();
  const workspace = Array.isArray(list.items)
    ? list.items.find((entry) => entry?.id === workspaceId && entry.workspaceType === "local")
    : null;
  if (typeof workspace?.path !== "string" || !path.isAbsolute(workspace.path)) throw new Error("Local project not found");
  return role === "engine" ? workspace.path : workspace.contentPath || workspace.path;
}

/** Copy files and folders recursively into a registered project without replacing existing files.
 * Copies have independent contents; the original is never modified or removed.
 * @param {string} workspacePath
 * @param {string[]} sources
 * @param {typeof copyFile} [copy]
 * @param {string} [folder]
 * @param {(source: string, path: string) => Promise<number>} [importDashboard]
 * @returns {Promise<import("@legalwork/types/desktop-ipc").WorkspaceCopyFilesResult>}
 */
export async function copyFilesIntoProject(workspacePath, sources, copy = copyFile, folder = "", importDashboard) {
  const project = await realpath(workspacePath);
  if (typeof folder !== "string" || path.isAbsolute(folder) || folder.split(/[/\\]/).includes("..")) throw new Error("Invalid project folder");
  const root = await realpath(path.join(project, folder));
  const relative = path.relative(project, root);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) throw new Error("Invalid project folder");
  if (!(await lstat(root)).isDirectory()) throw new Error("Project folder is unavailable");
  if (!Array.isArray(sources) || !sources.length || sources.some((source) => typeof source !== "string" || !path.isAbsolute(source))) {
    throw new Error("Native file paths are required");
  }
  /** @type {import("@legalwork/types/desktop-ipc").WorkspaceCopyFilesResult} */
  const result = { files: [] };
  async function copyEntry(source, parent, relativeParent, name = path.basename(source)) {
    const basename = path.basename(source);
    try {
      const original = await lstat(source);
      if (!original.isFile() && !original.isDirectory()) {
        result.files.push({ name, status: "failed", error: "file_only" });
        return;
      }
      if (await realpath(path.dirname(source)) === parent) {
        result.files.push({ name, path: path.join(relativeParent, basename), status: "already_here" });
        return;
      }
      if (original.isDirectory()) {
        const descendant = path.relative(await realpath(source), parent);
        if (!descendant || (!path.isAbsolute(descendant) && descendant !== ".." && !descendant.startsWith(`..${path.sep}`))) {
          result.files.push({ name, status: "failed", error: "recursive" });
          return;
        }
      }
      const dashboard = original.isFile() && /\.view\.json$/i.test(basename);
      const extension = dashboard ? ".view.json" : original.isFile() ? path.extname(basename) : "";
      const stem = basename.slice(0, basename.length - extension.length);
      let completed = false;
      for (let suffix = 1; suffix <= 10000; suffix += 1) {
        const destinationName = suffix === 1 ? basename : `${stem} (${suffix})${extension}`;
        const destination = path.join(parent, destinationName);
        const destinationPath = path.join(relativeParent, destinationName);
        let expectedSize = original.size;
        try {
          if (original.isDirectory()) await mkdir(destination);
          else if (dashboard) {
            if (!importDashboard) throw Object.assign(new Error("Dashboard import unavailable"), { code: "invalid_view_import" });
            expectedSize = await importDashboard(source, destinationPath);
          }
          else await copy(source, destination, constants.COPYFILE_EXCL);
        } catch (error) {
          if (error.code === "EEXIST") continue;
          throw error;
        }
        if (original.isDirectory()) {
          // Reserve a new folder before traversing; never merge into or overwrite an existing one.
          result.files.push({ name, path: destinationPath, status: "copied" });
          for (const child of await readdir(source)) {
            await copyEntry(path.join(source, child), destination, destinationPath, path.join(name, child));
          }
          await utimes(destination, original.atime, original.mtime);
          return;
        }
        try {
          const target = await lstat(destination);
          const current = await lstat(source).catch((error) => {
            if (error.code !== "ENOENT") throw error;
            return null;
          });
          if (!target.isFile() || !current || current.dev !== original.dev || current.ino !== original.ino ||
              current.size !== original.size || current.mtimeMs !== original.mtimeMs || target.size !== expectedSize) {
            await unlink(destination);
            result.files.push({ name, status: "failed", error: "changed" });
            completed = true;
            break;
          }
          await utimes(destination, original.atime, original.mtime);
        } catch (error) {
          // A failed copy keeps its source. Remove only our new destination.
          await unlink(destination).catch(() => {});
          throw error;
        }
        result.files.push({ name, path: destinationPath, status: "copied" });
        completed = true;
        break;
      }
      if (!completed) result.files.push({ name, status: "failed", error: "failed" });
    } catch (error) {
      result.files.push({ name, status: "failed", error: error.code === "ENOENT" ? "unavailable" : error.code === "invalid_view_import" ? "dashboard" : "failed" });
    }
  }
  for (const source of new Set(sources)) await copyEntry(source, root, folder);
  return result;
}

/** Native folder imports use the same dashboard validation and new-ID contract as app copies.
 * @param {Pick<import("@legalwork/types/desktop-ipc").LegalworkServerInfo, "baseUrl" | "ownerToken" | "clientToken">} server
 * @param {string} workspaceId
 * @returns {(source: string, destination: string) => Promise<number>}
 */
export function dashboardFileImporter(server, workspaceId) {
  return async (source, destination) => {
    if (!server.baseUrl) throw Object.assign(new Error("Dashboard import unavailable"), { code: "invalid_view_import" });
    if ((await lstat(source)).size > 2 * 1024 * 1024) throw Object.assign(new Error("Dashboard exceeds 2 MB"), { code: "invalid_view_import" });
    const response = await fetch(`${server.baseUrl.replace(/\/+$/, "")}/workspace/${encodeURIComponent(workspaceId)}/files/import`, {
      method: "POST", headers: { Authorization: `Bearer ${server.ownerToken || server.clientToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path: destination.split(path.sep).join("/"), dataBase64: (await readFile(source)).toString("base64") }),
      signal: AbortSignal.timeout(60_000),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.message || "Dashboard import failed"), { code: result.code === "file_exists" ? "EEXIST" : result.code });
    return result.bytes;
  };
}
