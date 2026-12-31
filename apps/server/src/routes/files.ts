import { resolveWithinRoot } from "../paths.js";
import { remapHistoricalFilePath } from "../lawoss/workspace-history.js";
import { writeConditionalText } from "../lawoss/conditional-text-write.js";
import { atomicWrite } from "../lawoss/atomic-write.js";
import { childPathWithin } from "../lawoss/path-within.js";
import { resolveWorkspaceFilePath, resolveReadableWorkspaceFilePath, recheckWorkspaceFilePath } from "../lawoss/filesystem-boundary.js";
import { nestedClientFileGuard } from "../lawoss/nested-client-files.js";
import { statWithAdvancedMtime } from "../lawoss/advance-mtime.js";
import { readWorkspaceText } from "../lawoss/workspace-text.js";
import { beginDocumentCapture, beginFileAction } from "../time-capture/routes.js";
import { resolveWorkspaceFile } from "../project-storage-paths.js";
import { storageFilenameSearchSchema } from "../file-storage/schema.js";
import { searchFilenames } from "../file-storage/filename-search.js";
import { within } from "../reviews/storage.js";
import { workspaceContentPath, workspaceFileRoot } from "../project-storage.js";
import { projectFileLinkSchema, projectFileSourceSchema, projectFilePath } from "../project-file-schema.js";
import { workspaceViewFiles } from "../views/repository.js";
import { isViewFile, copyViewFile, StoredViewSchema } from "../views/schema.js";
import { importProjectFile, renameProjectFileEntry, projectFileParent, readProjectFileLinks, updateProjectFileLinks } from "../project-file-links.js";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath } from "../lawoss/canonical-path.js";
import { mkdir, opendir, readFile, readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { recordAudit } from "../audit.js";
import { announceSyncChange } from "../app-sync-events.js";
import { releaseWatchedFolders, watchListedFolder } from "../folder-change-watch.js";
import { keepWorkspaceCopy } from "../file-storage/working-copy.js";
import { providerError, storagePath } from "../file-storage/common.js";
import { ApiError, fileWriteError } from "../errors.js"; // 🟡 LAWOSS #545
import { receiveRequestFile } from "../file-upload.js";
import { PDF_MAX_BYTES } from "../pdf-read-schema.js";
import { canonicalFilePath, withFileWriteLock, withFileWriteLocks } from "../file-write-lock.js";
import { FileSessionStore } from "../file-sessions.js";
import type { ApprovalRequest, ServerConfig, TokenScope, WorkspaceInfo } from "../types.js";
import { mergeableText, mergeText } from "../text-merge.js";
import { ensureDir, exists, shortId } from "../utils.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

const FILE_SESSION_DEFAULT_TTL_MS = 15 * 60 * 1000;
const FILE_SESSION_MIN_TTL_MS = 30 * 1000;
const FILE_SESSION_MAX_TTL_MS = 24 * 60 * 60 * 1000;
const FILE_SESSION_MAX_BATCH_ITEMS = 64;
const FILE_SESSION_MAX_FILE_BYTES = 5_000_000;
const FILE_SESSION_CATALOG_DEFAULT_LIMIT = 2000;
const FILE_SESSION_CATALOG_MAX_LIMIT = 10000;
const FILE_LIST_MAX_ENTRIES = 2000;
const projectNotesPath = /^Notes(?:\/[^/]+\.md)?$/i;
// Reuse ICU collation instead of constructing it for every sort comparison.
const fileNameCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function fileContentDisposition(type: "inline" | "attachment", filename: string): string {
  // Headers are byte strings. Keep an ASCII fallback and the exact UTF-8 name
  // in filename* (RFC 8187), including macOS decomposed Unicode filenames.
  const fallback = filename.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

type JsonResponse = (data: unknown, status?: number) => Response;
type ReadJsonBody = (request: Request) => Promise<Record<string, unknown>>;

interface RegisterFileRoutesOptions {
  routes: Route[];
  config: ServerConfig;
  beforeLargeWorkbook?: (signal: AbortSignal) => Promise<void>;
  jsonResponse: JsonResponse;
  readJsonBody: ReadJsonBody;
  ensureWritable: (config: ServerConfig) => void;
  requireApproval: (ctx: RequestContext, input: Omit<ApprovalRequest, "id" | "createdAt" | "actor">) => Promise<void>;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  resolveInboxEnabled: () => boolean;
  resolveOutboxEnabled: () => boolean;
  resolveInboxMaxBytes: () => number;
  scopeRank: (scope: TokenScope) => number;
}

function resolveInboxDir(workspaceRoot: string): string {
  return join(workspaceRoot, ".opencode", "legalwork", "inbox");
}

function resolveOutboxDir(workspaceRoot: string): string {
  return join(workspaceRoot, ".opencode", "legalwork", "outbox");
}

export function normalizeWorkspaceRelativePath(input: string, options: { allowSubdirs: boolean }): string {
  const raw = String(input ?? "").trim();
  if (!raw) {
    throw new ApiError(400, "invalid_path", "Path is required");
  }
  if (raw.includes("\u0000")) {
    throw new ApiError(400, "invalid_path", "Path contains null byte");
  }

  // A lot of user-facing surfaces (artifacts, tool logs) reference files as
  // `workspace/<path>` or `/workspace/<path>`. The server API expects
  // workspace-relative paths, so normalize those common prefixes here.
  let normalized = raw.replace(/\\/g, "/");
  normalized = normalized.replace(/^\/+/, "");
  normalized = normalized.replace(/^\.\//, "");
  normalized = normalized.replace(/^workspaces\/[^/]+\//i, "");
  normalized = normalized.replace(/^workspace\/(?:ws_[^/]+|\d+|[0-9a-f-]{6,})\//i, "");
  normalized = normalized.replace(/^workspace\//, "");
  normalized = normalized.replace(/^\/+/, "");

  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length) {
    throw new ApiError(400, "invalid_path", "Path is required");
  }
  if (!options.allowSubdirs && parts.length > 1) {
    throw new ApiError(400, "invalid_path", "Subdirectories are not allowed");
  }
  for (const part of parts) {
    if (part === "." || part === "..") {
      throw new ApiError(400, "invalid_path", "Path traversal is not allowed");
    }
  }
  return parts.join("/");
}

export function isSupportedWorkspaceTextFilePath(relativePath: string): boolean {
  if (basename(relativePath) === "okf.config") return true;
  const lowered = relativePath.toLowerCase();
  return [
    ".md",
    ".mdx",
    ".markdown",
    ".csv",
    ".tsv",
    ".json",
    ".jsonc",
    ".yaml",
    ".yml",
    ".toml",
    ".xml",
    ".html",
    ".htm",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
    ".py",
    ".pyw",
    ".sql",
    ".sh",
    ".bash",
    ".zsh",
    ".css",
    ".scss",
    ".sass",
    ".txt",
    ".log",
  ].some((ext) =>
    lowered.endsWith(ext),
  );
}

const resolveSafeChildPath = resolveWorkspaceFilePath;

function normalizeProjectFileReference(workspace: WorkspaceInfo, input: string, options: { allowSubdirs: boolean }): string {
  if (isAbsolute(input)) {
    try { return resolveWorkspaceFile(workspace, input).reference; }
    catch (error) { if (!/^\/workspace(?:s)?\//i.test(input)) throw error; }
  }
  return normalizeWorkspaceRelativePath(input, options);
}

function resolveProjectFile(workspace: WorkspaceInfo, file: string): string {
  return resolveWorkspaceFile(workspace, file).path;
}

function encodeArtifactId(path: string): string {
  return Buffer.from(path, "utf8").toString("base64url");
}

function decodeArtifactId(id: string): string {
  const raw = (id ?? "").trim();
  if (!raw) {
    throw new ApiError(400, "invalid_artifact", "Artifact id is required");
  }
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    return normalizeWorkspaceRelativePath(decoded, { allowSubdirs: true });
  } catch {
    throw new ApiError(400, "invalid_artifact", "Artifact id is invalid");
  }
}

function contentTypeForPath(path: string): string {
  const lowered = path.toLowerCase();
  if (lowered.endsWith(".html") || lowered.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lowered.endsWith(".svg")) return "image/svg+xml";
  if (lowered.endsWith(".png")) return "image/png";
  if (lowered.endsWith(".jpg") || lowered.endsWith(".jpeg")) return "image/jpeg";
  if (lowered.endsWith(".gif")) return "image/gif";
  if (lowered.endsWith(".webp")) return "image/webp";
  if (lowered.endsWith(".pdf")) return "application/pdf";
  if (lowered.endsWith(".csv")) return "text/csv; charset=utf-8";
  if (lowered.endsWith(".tsv")) return "text/tab-separated-values; charset=utf-8";
  if (lowered.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (lowered.endsWith(".xls")) return "application/vnd.ms-excel";
  if (lowered.endsWith(".ods")) return "application/vnd.oasis.opendocument.spreadsheet";
  if (lowered.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  if (lowered.endsWith(".ppt")) return "application/vnd.ms-powerpoint";
  if (lowered.endsWith(".pptm")) return "application/vnd.ms-powerpoint.presentation.macroEnabled.12";
  if (lowered.endsWith(".potx")) return "application/vnd.openxmlformats-officedocument.presentationml.template";
  if (lowered.endsWith(".pot")) return "application/vnd.ms-powerpoint";
  if (lowered.endsWith(".odp")) return "application/vnd.oasis.opendocument.presentation";
  if (isSupportedWorkspaceTextFilePath(path)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

type ArtifactTargetInput = {
  kind?: unknown;
  value?: unknown;
  name?: unknown;
  preview?: unknown;
  confidence?: unknown;
  reason?: unknown;
};

function artifactPreviewForPath(path: string): string {
  if (isViewFile(path)) return "view";
  const lowered = path.toLowerCase();
  if (/\.(md|markdown|mdx)$/.test(lowered)) return "markdown";
  if (/\.(csv|tsv|xlsx|xls|ods)$/.test(lowered)) return "sheet";
  if (/\.(ppt|pptx|pptm|pot|potx|odp|key|sxi)$/.test(lowered)) return "slides";
  if (/\.(docx|docm|dotx|dotm)$/.test(lowered)) return "word";
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(lowered)) return "image";
  if (lowered.endsWith(".pdf")) return "pdf";
  if (/\.(html|htm)$/.test(lowered)) return "html";
  if (isSupportedWorkspaceTextFilePath(path)) return "text";
  return "external";
}

function normalizeUrlTarget(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

// Replies often list only a basename below a folder heading. Resolve it only
// when it names one file in the project; never choose between duplicate names.
async function workspaceArtifactNames(workspaceRoot: string): Promise<Map<string, string | null>> {
  const names = new Map<string, string | null>();
  const pending = [workspaceRoot];
  let visited = 0;
  try {
    for (const directory of pending) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        // An incomplete scan cannot establish uniqueness.
        if (++visited > 10_000) return new Map();
        const path = join(directory, entry.name);
        if (entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules") pending.push(path);
        if (!entry.isFile()) continue;
        const name = entry.name.toLowerCase();
        names.set(name, names.has(name) ? null : relative(workspaceRoot, path).replace(/\\/g, "/"));
      }
    }
  } catch {
    return new Map();
  }
  return names;
}

export async function resolveWorkspaceArtifactTargets(workspaceRoot: string, input: unknown, scope: TokenScope = "owner", previousPaths: string[] = []): Promise<Array<Record<string, unknown>>> {
  const targets = Array.isArray(input) ? input.slice(0, 80) : [];
  const results = new Map<string, Record<string, unknown>>();
  const workspaceResolved = resolve(workspaceRoot);
  let artifactNames: Map<string, string | null> | undefined;

  for (const item of targets) {
    if (!item || typeof item !== "object") continue;
    const target = item as ArtifactTargetInput;
    const kind = target.kind === "url" ? "url" : "file";
    const rawValue = typeof target.value === "string" ? target.value.trim() : "";
    if (!rawValue) continue;
    const confidence = typeof target.confidence === "number" && Number.isFinite(target.confidence) ? target.confidence : 0;
    const reason = typeof target.reason === "string" ? target.reason : "server";

    if (kind === "url") {
      const url = normalizeUrlTarget(rawValue);
      if (!url) continue;
      const key = `url:${url}`;
      const next = {
        id: key,
        kind: "url",
        value: url,
        name: typeof target.name === "string" && target.name.trim() ? target.name.trim() : url,
        preview: "browser",
        confidence,
        reason,
        exists: true,
      };
      const previous = results.get(key);
      if (!previous || confidence >= Number(previous.confidence ?? 0)) results.set(key, next);
      continue;
    }

    let relativePath: string;
    try {
      if (isAbsolute(rawValue)) {
        const absolutePath = remapHistoricalFilePath({ id: "", name: "", preset: "", workspaceType: "local", path: workspaceRoot, previousPaths }, rawValue);
        const pathFromWorkspace = relative(workspaceResolved, absolutePath);
        if (!pathFromWorkspace || pathFromWorkspace === ".." || pathFromWorkspace.startsWith(`..${sep}`) || isAbsolute(pathFromWorkspace)) {
          continue;
        }
        relativePath = normalizeWorkspaceRelativePath(pathFromWorkspace, { allowSubdirs: true });
      } else {
        relativePath = normalizeWorkspaceRelativePath(rawValue, { allowSubdirs: true });
      }
    } catch {
      continue;
    }
    let absPath: string;
    try { absPath = await resolveReadableWorkspaceFilePath(workspaceRoot, relativePath, scope); } catch { continue; }
    if (!isAbsolute(rawValue) && !relativePath.includes("/") && !(await exists(absPath))) {
      artifactNames ??= await workspaceArtifactNames(workspaceResolved);
      const matchedPath = artifactNames.get(relativePath.toLowerCase());
      if (matchedPath) {
        relativePath = matchedPath;
        try { absPath = await resolveReadableWorkspaceFilePath(workspaceRoot, relativePath, scope); } catch { continue; }
      }
    }
    const key = `file:${relativePath.toLowerCase()}`;
    let existsFile = false;
    let size: number | undefined;
    let updatedAt: number | undefined;
    let kindValue: "file" | "dir" | "other" | undefined;
    if (await exists(absPath)) {
      const canonical = await realpath(absPath);
      const canonicalRoot = await realpath(workspaceRoot);
      if (!childPathWithin(canonicalRoot, relative(canonicalRoot, canonical))) continue;
      const info = await stat(absPath);
      kindValue = info.isFile() ? "file" : info.isDirectory() ? "dir" : "other";
      existsFile = info.isFile();
      size = info.size;
      updatedAt = info.mtimeMs;
    }
    const view = existsFile && isViewFile(relativePath)
      ? StoredViewSchema.safeParse(await workspaceViewFiles(workspaceRoot).read(relativePath).then(bytes => JSON.parse(bytes.toString())).catch(() => null))
      : null;
    const next = {
      id: key,
      kind: "file",
      value: relativePath,
      name: basename(relativePath),
      preview: artifactPreviewForPath(relativePath),
      ...(view?.success ? { documentType: view.data.mode } : {}),
      confidence,
      reason,
      exists: existsFile,
      fileKind: kindValue,
      size,
      updatedAt,
      contentType: contentTypeForPath(relativePath),
    };
    const previous = results.get(key);
    if (!previous || confidence >= Number(previous.confidence ?? 0)) results.set(key, next);
  }

  return Array.from(results.values());
}

function encodeInboxId(path: string): string {
  return encodeArtifactId(path);
}

function decodeInboxId(id: string): string {
  try {
    return decodeArtifactId(id);
  } catch {
    throw new ApiError(400, "invalid_inbox_item", "Inbox item id is invalid");
  }
}

async function listArtifacts(outboxRoot: string): Promise<Array<{ id: string; path: string; size: number; updatedAt: number }>> {
  const rootResolved = resolve(outboxRoot);
  if (!(await exists(rootResolved))) return [];

  const items: Array<{ id: string; path: string; size: number; updatedAt: number }> = [];
  const walk = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = normalizeWorkspaceRelativePath(relative(rootResolved, abs), { allowSubdirs: true });
      const info = await stat(abs);
      items.push({
        id: encodeArtifactId(rel),
        path: rel,
        size: info.size,
        updatedAt: info.mtimeMs,
      });
    }
  };

  try {
    await walk(rootResolved);
  } catch {
    return [];
  }

  items.sort((a, b) => b.updatedAt - a.updatedAt);
  return items;
}

async function listInbox(inboxRoot: string): Promise<Array<{ id: string; path: string; size: number; updatedAt: number; name: string }>> {
  const items = await listArtifacts(inboxRoot);
  return items.map((item) => ({
    ...item,
    id: encodeInboxId(item.path),
    name: basename(item.path),
  }));
}

type FileSessionCatalogEntry = {
  path: string;
  kind: "file" | "dir";
  size: number;
  mtimeMs: number;
  revision: string;
};

function fileRevision(info: { mtimeMs: number; size: number }): string {
  return `${Math.floor(info.mtimeMs)}:${info.size}`;
}

function parseFileSessionTtlMs(input: unknown): number {
  const raw = typeof input === "number" && Number.isFinite(input) ? input : Number.NaN;
  if (Number.isNaN(raw)) return FILE_SESSION_DEFAULT_TTL_MS;
  const ttlMs = Math.floor(raw * 1000);
  if (ttlMs < FILE_SESSION_MIN_TTL_MS) return FILE_SESSION_MIN_TTL_MS;
  if (ttlMs > FILE_SESSION_MAX_TTL_MS) return FILE_SESSION_MAX_TTL_MS;
  return ttlMs;
}

function parseCatalogLimit(input: string | null): number {
  if (!input) return FILE_SESSION_CATALOG_DEFAULT_LIMIT;
  const parsed = Number(input);
  if (!Number.isFinite(parsed) || parsed <= 0) return FILE_SESSION_CATALOG_DEFAULT_LIMIT;
  return Math.min(Math.floor(parsed), FILE_SESSION_CATALOG_MAX_LIMIT);
}

function parseSessionCursor(input: string | null): number {
  if (!input) return 0;
  const parsed = Number(input);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.floor(parsed);
}

function parseCatalogPathFilter(input: string | null): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  return normalizeWorkspaceRelativePath(trimmed, { allowSubdirs: true });
}

function matchesCatalogFilter(path: string, filter: string | null): boolean {
  if (!filter) return true;
  return path === filter || path.startsWith(`${filter}/`);
}

function normalizeResolvedRelativePath(input: string): string {
  const normalized = input.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length) {
    throw new ApiError(400, "invalid_path", "Path is required");
  }
  for (const part of parts) {
    if (part === "." || part === "..") {
      throw new ApiError(400, "invalid_path", "Path traversal is not allowed");
    }
  }
  return parts.join("/");
}

async function listWorkspaceCatalogEntries(workspaceRoot: string): Promise<FileSessionCatalogEntry[]> {
  const rootResolved = resolve(workspaceRoot);
  const items: FileSessionCatalogEntry[] = [];

  const walk = async (dirPath: string) => {
    const entries = await readdir(dirPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absPath = join(dirPath, entry.name);
      const relRaw = relative(rootResolved, absPath).replace(/\\/g, "/");
      const rel = normalizeResolvedRelativePath(relRaw);

      if (entry.isDirectory()) {
        const info = await stat(absPath);
        items.push({
          path: rel,
          kind: "dir",
          size: 0,
          mtimeMs: info.mtimeMs,
          revision: fileRevision({ mtimeMs: info.mtimeMs, size: 0 }),
        });
        await walk(absPath);
        continue;
      }

      if (!entry.isFile()) continue;
      const info = await stat(absPath);
      items.push({
        path: rel,
        kind: "file",
        size: info.size,
        mtimeMs: info.mtimeMs,
        revision: fileRevision(info),
      });
    }
  };

  if (await exists(rootResolved)) {
    await walk(rootResolved);
  }

  items.sort((a, b) => a.path.localeCompare(b.path));
  return items;
}

function parseBatchPathList(input: unknown, workspace: WorkspaceInfo): string[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, "invalid_payload", "paths must be an array");
  }
  if (!input.length) {
    throw new ApiError(400, "invalid_payload", "paths must not be empty");
  }
  if (input.length > FILE_SESSION_MAX_BATCH_ITEMS) {
    throw new ApiError(400, "invalid_payload", `paths must include <= ${FILE_SESSION_MAX_BATCH_ITEMS} items`);
  }
  return input.map((raw) => normalizeProjectFileReference(workspace, String(raw ?? ""), { allowSubdirs: true }));
}

function parseBatchWriteList(input: unknown, workspace: WorkspaceInfo): Array<{ path: string; contentBase64: string; ifMatchRevision?: string; force?: boolean }> {
  if (!Array.isArray(input)) {
    throw new ApiError(400, "invalid_payload", "writes must be an array");
  }
  if (!input.length) {
    throw new ApiError(400, "invalid_payload", "writes must not be empty");
  }
  if (input.length > FILE_SESSION_MAX_BATCH_ITEMS) {
    throw new ApiError(400, "invalid_payload", `writes must include <= ${FILE_SESSION_MAX_BATCH_ITEMS} items`);
  }

  return input.map((raw) => {
    if (!raw || typeof raw !== "object") {
      throw new ApiError(400, "invalid_payload", "write entries must be objects");
    }
    const record = raw as Record<string, unknown>;
    const contentBase64 = typeof record.contentBase64 === "string" ? record.contentBase64.trim() : "";
    if (!contentBase64) {
      throw new ApiError(400, "invalid_payload", "contentBase64 is required");
    }
    const ifMatchRevision =
      typeof record.ifMatchRevision === "string" && record.ifMatchRevision.trim().length
        ? record.ifMatchRevision.trim()
        : undefined;
    return {
      path: normalizeProjectFileReference(workspace, String(record.path ?? ""), { allowSubdirs: true }),
      contentBase64,
      ...(ifMatchRevision ? { ifMatchRevision } : {}),
      ...(record.force === true ? { force: true } : {}),
    };
  });
}

export function registerFileRoutes(options: RegisterFileRoutesOptions): void {
  const {
    routes,
    config,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    requireApproval,
    requireClientScope,
    resolveWorkspace,
    resolveInboxEnabled,
    resolveOutboxEnabled,
    resolveInboxMaxBytes,
    scopeRank,
  } = options;
  const fileSessions = new FileSessionStore();
  // LAWOSS (#264): no file route reaches into the folder of another client registered inside this client.
  const nestedClients = nestedClientFileGuard(config);
  const readable = async (ctx: RequestContext, root: string, path: string, allowRoot = false) => {
    const absolute = await resolveReadableWorkspaceFilePath(root, path, ctx.actor?.scope ?? (ctx.actor?.type === "host" ? "owner" : "viewer"), { allowRoot });
    await nestedClients.assert(root, absolute);
    return absolute;
  };
  const resolveSafeChildPath = async (root: string, child: string, options?: Parameters<typeof resolveWorkspaceFilePath>[2]) => {
    const absolute = await resolveWorkspaceFilePath(root, child, options);
    await nestedClients.assert(root, absolute);
    return absolute;
  };

  const serializeFileSession = (session: {
    id: string;
    workspaceId: string;
    createdAt: number;
    expiresAt: number;
    canWrite: boolean;
  }) => ({
    id: session.id,
    workspaceId: session.workspaceId,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    ttlMs: Math.max(0, session.expiresAt - Date.now()),
    canWrite: session.canWrite,
  });

  const resolveFileSession = (ctx: RequestContext, sessionId: string) => {
    const session = fileSessions.get(sessionId);
    if (!session) {
      throw new ApiError(404, "file_session_not_found", "File session not found");
    }

    if (!ctx.actor?.tokenHash || session.actorTokenHash !== ctx.actor.tokenHash) {
      throw new ApiError(403, "forbidden", "File session does not belong to this token");
    }

    const workspace = config.workspaces.find((item) => item.id === session.workspaceId);
    if (!workspace) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found for this file session");
    }

    return { session, workspace };
  };

  const recordWorkspaceFileEvent = (workspaceId: string, input: { type: "write" | "delete" | "rename" | "mkdir"; path: string; toPath?: string; revision?: string }) => {
    fileSessions.recordWorkspaceEvent({ workspaceId, ...input });
    if (projectNotesPath.test(input.path) || (input.toPath && projectNotesPath.test(input.toPath)))
      announceSyncChange(config, "projectNotes");
  };

  addRoute(routes, "GET", "/workspace/:id/inbox", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    if (!resolveInboxEnabled()) {
      return jsonResponse({ items: [] });
    }
    const inboxRoot = await resolveSafeChildPath(workspace.path, resolveInboxDir(workspace.path));
    const items = await listInbox(inboxRoot);
    return jsonResponse({ items });
  });

  addRoute(routes, "GET", "/workspace/:id/inbox/:inboxId", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    if (!resolveInboxEnabled()) {
      throw new ApiError(404, "inbox_disabled", "Workspace inbox is disabled");
    }
    const inboxRoot = await resolveSafeChildPath(workspace.path, resolveInboxDir(workspace.path));
    const relativePath = decodeInboxId(ctx.params.inboxId);
    const absPath = await readable(ctx, workspace.path, join(inboxRoot, relativePath));
    if (!(await exists(absPath))) {
      throw new ApiError(404, "inbox_item_not_found", "Inbox item not found");
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new ApiError(404, "inbox_item_not_found", "Inbox item not found");
    }

    const headers = new Headers();
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Length", String(info.size));
    headers.set("Content-Disposition", fileContentDisposition("attachment", basename(relativePath)));
    const stream = Readable.toWeb(createReadStream(absPath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  addRoute(routes, "POST", "/workspace/:id/inbox", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    if (!resolveInboxEnabled()) {
      throw new ApiError(404, "inbox_disabled", "Workspace inbox is disabled");
    }
    const workspace = await resolveWorkspace(config, ctx.params.id);

    const contentType = ctx.request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      throw new ApiError(400, "invalid_payload", "Expected multipart/form-data");
    }
    const form = await ctx.request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError(400, "file_required", "Form field 'file' is required");
    }

    const queryPath = (ctx.url.searchParams.get("path") ?? "").trim();
    const formPath = typeof form.get("path") === "string" ? String(form.get("path") || "").trim() : "";
    const requestedPath = queryPath || formPath || file.name;

    const relativePath = normalizeWorkspaceRelativePath(requestedPath, { allowSubdirs: true });
    const inboxRoot = await resolveSafeChildPath(workspace.path, resolveInboxDir(workspace.path));
    const dest = await resolveSafeChildPath(workspace.path, join(inboxRoot, relativePath));
    const maxBytes = resolveInboxMaxBytes();
    if (file.size > maxBytes) {
      throw new ApiError(413, "file_too_large", "File exceeds upload limit", { maxBytes, size: file.size });
    }

    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "workspace.inbox.upload",
      summary: `Upload ${relativePath} to inbox`,
      paths: [dest],
    });

    await recheckWorkspaceFilePath(workspace.path, resolveInboxDir(workspace.path), inboxRoot);
    await recheckWorkspaceFilePath(workspace.path, join(resolveInboxDir(workspace.path), relativePath), dest);
    const capture = await beginFileAction(config, ctx, workspace.id, relativePath, "workspace inbox", "Attached");
    await ensureDir(dirname(dest));
    const bytes = Buffer.from(await file.arrayBuffer());
    await atomicWrite(dest, file => file.writeFile(bytes), { signal: ctx.request.signal });

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "workspace.inbox.upload",
      target: dest,
      summary: `Uploaded ${relativePath} to inbox`,
      timestamp: Date.now(),
    });

    await capture?.();
    return jsonResponse({ ok: true, path: relativePath, bytes: file.size });
  });

  addRoute(routes, "GET", "/workspace/:id/artifacts", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    if (!resolveOutboxEnabled()) {
      return jsonResponse({ items: [] });
    }
    const outboxRoot = await resolveSafeChildPath(workspace.path, resolveOutboxDir(workspace.path));
    const items = await listArtifacts(outboxRoot);
    return jsonResponse({ items });
  });

  addRoute(routes, "GET", "/workspace/:id/artifacts/:artifactId", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    if (!resolveOutboxEnabled()) {
      throw new ApiError(404, "outbox_disabled", "Workspace outbox is disabled");
    }
    const outboxRoot = await resolveSafeChildPath(workspace.path, resolveOutboxDir(workspace.path));
    const relativePath = decodeArtifactId(ctx.params.artifactId);
    const absPath = await readable(ctx, workspace.path, join(outboxRoot, relativePath));
    if (!(await exists(absPath))) {
      throw new ApiError(404, "artifact_not_found", "Artifact not found");
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new ApiError(404, "artifact_not_found", "Artifact not found");
    }

    const headers = new Headers();
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Length", String(info.size));
    headers.set("Content-Disposition", fileContentDisposition("attachment", basename(relativePath)));
    const stream = Readable.toWeb(createReadStream(absPath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  addRoute(routes, "POST", "/workspace/:id/artifacts/resolve", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const items = await resolveWorkspaceArtifactTargets(workspace.path, body.targets, ctx.actor?.scope, workspace.previousPaths);
    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/workspace/:id/files/sessions", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const ttlMs = parseFileSessionTtlMs(body.ttlSeconds);
    const requestWrite = body.write !== false;
    const canWrite =
      requestWrite &&
      !config.readOnly &&
      scopeRank(ctx.actor?.scope ?? "viewer") >= scopeRank("collaborator");

    const session = fileSessions.create({
      workspaceId: workspace.id,
      workspaceRoot: workspace.path,
      actorTokenHash: ctx.actor?.tokenHash ?? "",
      actorScope: ctx.actor?.scope ?? "viewer",
      canWrite,
      ttlMs,
    });

    return jsonResponse({ session: serializeFileSession(session) });
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/renew", "client", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const ttlMs = parseFileSessionTtlMs(body.ttlSeconds);
    const { session } = resolveFileSession(ctx, ctx.params.sessionId);
    const renewed = fileSessions.renew(session.id, ttlMs);
    if (!renewed) {
      throw new ApiError(404, "file_session_not_found", "File session not found");
    }
    return jsonResponse({ session: serializeFileSession(renewed) });
  });

  addRoute(routes, "DELETE", "/files/sessions/:sessionId", "client", async (ctx) => {
    const { session } = resolveFileSession(ctx, ctx.params.sessionId);
    fileSessions.close(session.id);
    return jsonResponse({ ok: true });
  });

  addRoute(routes, "GET", "/files/sessions/:sessionId/catalog/snapshot", "client", async (ctx) => {
    const { workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    const prefix = parseCatalogPathFilter(ctx.url.searchParams.get("prefix"));
    const after = parseCatalogPathFilter(ctx.url.searchParams.get("after"));
    const includeDirs = ctx.url.searchParams.get("includeDirs") !== "false";
    const limit = parseCatalogLimit(ctx.url.searchParams.get("limit"));

    const entries = await listWorkspaceCatalogEntries(workspace.path);
    const visible = [];
    for (const entry of entries) {
      try { await readable(ctx, workspace.path, entry.path); visible.push(entry); } catch { /* inaccessible entry */ }
    }
    const filtered = visible.filter((entry) => {
      if (!includeDirs && entry.kind === "dir") return false;
      if (!matchesCatalogFilter(entry.path, prefix)) return false;
      if (after && entry.path <= after) return false;
      return true;
    });

    const items = filtered.slice(0, limit);
    const truncated = filtered.length > items.length;
    const nextAfter = truncated ? items[items.length - 1]?.path : undefined;
    const events = fileSessions.listWorkspaceEvents(workspace.id, Number.MAX_SAFE_INTEGER);

    return jsonResponse({
      sessionId: ctx.params.sessionId,
      workspaceId: workspace.id,
      generatedAt: Date.now(),
      cursor: events.cursor,
      total: filtered.length,
      truncated,
      nextAfter,
      items,
    });
  });

  addRoute(routes, "GET", "/files/sessions/:sessionId/catalog/events", "client", async (ctx) => {
    const { workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    const since = parseSessionCursor(ctx.url.searchParams.get("since"));
    const events = fileSessions.listWorkspaceEvents(workspace.id, since);
    return jsonResponse(events);
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/read-batch", "client", async (ctx) => {
    const { workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    const body = await readJsonBody(ctx.request);
    const paths = parseBatchPathList(body.paths, workspace);
    const items: Array<Record<string, unknown>> = [];

    for (const relativePath of paths) {
      try {
        const absPath = await readable(ctx, workspace.path, relativePath);
        if (!(await exists(absPath))) {
          items.push({ ok: false, path: relativePath, code: "file_not_found", message: "File not found" });
          continue;
        }
        const info = await stat(absPath);
        if (!info.isFile()) {
          items.push({ ok: false, path: relativePath, code: "file_not_found", message: "File not found" });
          continue;
        }
        if (info.size > FILE_SESSION_MAX_FILE_BYTES) {
          items.push({
            ok: false,
            path: relativePath,
            code: "file_too_large",
            message: "File exceeds size limit",
            maxBytes: FILE_SESSION_MAX_FILE_BYTES,
            size: info.size,
          });
          continue;
        }

        const content = await readFile(absPath);
        items.push({
          ok: true,
          path: relativePath,
          kind: "file",
          bytes: info.size,
          updatedAt: info.mtimeMs,
          revision: fileRevision(info),
          contentBase64: content.toString("base64"),
        });
      } catch (error) {
        const message = error instanceof ApiError ? error.message : "Unable to read file";
        const code = error instanceof ApiError ? error.code : "read_failed";
        items.push({ ok: false, path: relativePath, code, message });
      }
    }

    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/write-batch", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const { session, workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    if (!session.canWrite) {
      throw new ApiError(403, "forbidden", "File session is read-only");
    }

    const body = await readJsonBody(ctx.request);
    const writes = parseBatchWriteList(body.writes, workspace);
    const items: Array<Record<string, unknown>> = [];

    const plan: Array<{
      path: string;
      absPath: string;
      bytes: Buffer;
      ifMatchRevision?: string;
      force?: boolean;
      beforeRevision: string | null;
    }> = [];

    for (const write of writes) {
      try {
        const absPath = await resolveSafeChildPath(workspace.path, write.path);
        const bytes = Buffer.from(write.contentBase64, "base64");
        if (bytes.byteLength > FILE_SESSION_MAX_FILE_BYTES) {
          items.push({
            ok: false,
            path: write.path,
            code: "file_too_large",
            message: "File exceeds size limit",
            maxBytes: FILE_SESSION_MAX_FILE_BYTES,
            size: bytes.byteLength,
          });
          continue;
        }

        const before = (await exists(absPath)) ? await stat(absPath) : null;
        if (before && !before.isFile()) {
          items.push({ ok: false, path: write.path, code: "invalid_path", message: "Path must point to a file" });
          continue;
        }
        const beforeRevision = before ? fileRevision(before) : null;
        if (!write.force && write.ifMatchRevision && write.ifMatchRevision !== beforeRevision) {
          items.push({
            ok: false,
            path: write.path,
            code: "conflict",
            message: "File changed since it was loaded",
            expectedRevision: write.ifMatchRevision,
            currentRevision: beforeRevision,
          });
          continue;
        }

        plan.push({
          path: write.path,
          absPath,
          bytes,
          beforeRevision,
          ...(write.ifMatchRevision ? { ifMatchRevision: write.ifMatchRevision } : {}),
          ...(write.force ? { force: true } : {}),
        });
      } catch (error) {
        const message = error instanceof ApiError ? error.message : "Invalid write request";
        const code = error instanceof ApiError ? error.code : "invalid_payload";
        items.push({ ok: false, path: write.path, code, message });
      }
    }

    if (plan.length) {
      await requireApproval(ctx, {
        workspaceId: workspace.id,
        action: "workspace.files.session.write",
        summary: `Write ${plan.length} file(s) via file session`,
        paths: plan.map((item) => item.absPath),
      });
    }

    for (const entry of plan) {
      try {
        await withFileWriteLock(entry.absPath, async () => {
          await recheckWorkspaceFilePath(workspace.path, entry.path, entry.absPath);
          const before = (await exists(entry.absPath)) ? await stat(entry.absPath) : null;
          const currentRevision = before ? fileRevision(before) : null;
          if (!entry.force && entry.ifMatchRevision && currentRevision !== entry.ifMatchRevision) {
            items.push({
              ok: false,
              path: entry.path,
              code: "conflict",
              message: "File changed before write could be applied",
              expectedRevision: entry.ifMatchRevision,
              currentRevision,
            });
            return;
          }

          await ensureDir(dirname(entry.absPath));
          await atomicWrite(entry.absPath, file => file.writeFile(entry.bytes), { signal: ctx.request.signal });
          const after = await statWithAdvancedMtime(entry.absPath, before ? before.mtimeMs : null); // 🟡 LAWOSS: Windows granularita času
          const revision = fileRevision(after);

          recordWorkspaceFileEvent(workspace.id, { type: "write", path: entry.path, revision });

          await recordAudit(workspace.path, {
            id: shortId(),
            workspaceId: workspace.id,
            actor: ctx.actor ?? { type: "remote" },
            action: "workspace.files.session.write",
            target: entry.absPath,
            summary: `Wrote ${entry.path} via file session`,
            timestamp: Date.now(),
          });

          items.push({
            ok: true,
            path: entry.path,
            bytes: entry.bytes.byteLength,
            updatedAt: after.mtimeMs,
            revision,
            previousRevision: entry.beforeRevision,
          });
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to write file";
        items.push({ ok: false, path: entry.path, code: "write_failed", message });
      }
    }

    const events = fileSessions.listWorkspaceEvents(workspace.id, Number.MAX_SAFE_INTEGER);
    return jsonResponse({ items, cursor: events.cursor });
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/ops", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const { session, workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    if (!session.canWrite) {
      throw new ApiError(403, "forbidden", "File session is read-only");
    }

    const body = await readJsonBody(ctx.request);
    const operations = Array.isArray(body.operations)
      ? (body.operations as Array<Record<string, unknown>>)
      : null;
    if (!operations || !operations.length) {
      throw new ApiError(400, "invalid_payload", "operations must be a non-empty array");
    }
    if (operations.length > FILE_SESSION_MAX_BATCH_ITEMS) {
      throw new ApiError(400, "invalid_payload", `operations must include <= ${FILE_SESSION_MAX_BATCH_ITEMS} items`);
    }

    const items: Array<Record<string, unknown>> = [];
    const approvedTargets = new Map<string, { canonical: string; leaf: string }>();
    const operationPaths: string[] = [];
    for (const op of operations) {
      const type = String(op.type ?? "").trim();
      for (const value of [op.path, op.from, op.to]) {
        if (typeof value !== "string" || !value.trim()) continue;
        const path = normalizeWorkspaceRelativePath(value, { allowSubdirs: true });
        const target = {
          canonical: await resolveSafeChildPath(workspace.path, path),
          leaf: await resolveSafeChildPath(workspace.path, path, { preserveLeaf: true }),
        };
        approvedTargets.set(path, target);
        operationPaths.push(type === "delete" || type === "rename" ? target.leaf : target.canonical);
      }
    }
    const approvalPaths = [...new Set(operationPaths)];
    const approvedTarget = async (path: string, preserveLeaf = false) => {
      const approved = approvedTargets.get(path);
      if (!approved) throw new ApiError(400, "invalid_operation", "Operation path was not included in the approval");
      await recheckWorkspaceFilePath(workspace.path, path, approved.canonical);
      if (!preserveLeaf) return approved.canonical;
      const leaf = await resolveSafeChildPath(workspace.path, path, { preserveLeaf: true });
      // A link and its target have the same realpath, but rm/rename operate on
      // different nodes. Approval must bind that node as well as containment.
      if (leaf !== approved.leaf) throw new ApiError(409, "path_changed", "File path changed while the operation was awaiting approval");
      return leaf;
    };

    if (approvalPaths.length) {
      await requireApproval(ctx, {
        workspaceId: workspace.id,
        action: "workspace.files.session.ops",
        summary: `Apply ${operations.length} file operation(s) via file session`,
        paths: approvalPaths,
      });
    }
    releaseWatchedFolders(approvalPaths);

    for (const op of operations) {
      const type = String(op.type ?? "").trim();
      try {
        if (type === "mkdir") {
          const path = normalizeWorkspaceRelativePath(String(op.path ?? ""), { allowSubdirs: true });
          const absPath = await approvedTarget(path);
          if (op.exclusive === true) await mkdir(absPath);
          else await ensureDir(absPath);
          recordWorkspaceFileEvent(workspace.id, { type: "mkdir", path });
          items.push({ ok: true, type, path });
          continue;
        }

        if (type === "delete") {
          const path = normalizeWorkspaceRelativePath(String(op.path ?? ""), { allowSubdirs: true });
          const absPath = await approvedTarget(path, true);
          await withFileWriteLock(absPath, async () => {
            if (!(await exists(absPath))) {
              items.push({ ok: false, type, path, code: "file_not_found", message: "Path not found" });
              return;
            }
            await rm(absPath, { recursive: op.recursive === true, force: false });
            recordWorkspaceFileEvent(workspace.id, { type: "delete", path });
            items.push({ ok: true, type, path });
          });
          continue;
        }

        if (type === "rename") {
          const from = normalizeWorkspaceRelativePath(String(op.from ?? ""), { allowSubdirs: true });
          const to = normalizeWorkspaceRelativePath(String(op.to ?? ""), { allowSubdirs: true });
          const fromAbs = await approvedTarget(from, true);
          const toAbs = await approvedTarget(to, true);
          await withFileWriteLocks([fromAbs, toAbs], async () => {
            if (!(await exists(fromAbs))) {
              items.push({ ok: false, type, from, to, code: "file_not_found", message: "Source path not found" });
              return;
            }
            if (op.overwrite === false && from !== to && await exists(toAbs)) {
              items.push({ ok: false, type, from, to, code: "file_exists", message: "An item with this name already exists" });
              return;
            }
            await ensureDir(dirname(toAbs));
            const root = resolveWorkspaceFile(workspace, from).root;
            if (root !== resolveWorkspaceFile(workspace, to).root) throw new ApiError(400, "rename_root", "Use copy to save an attachment into the document folder.");
            await renameProjectFileEntry(root, resolveWorkspaceFile(workspace, from).relativePath, resolveWorkspaceFile(workspace, to).relativePath, workspace.path);
            recordWorkspaceFileEvent(workspace.id, { type: "rename", path: from, toPath: to });
            items.push({ ok: true, type, from, to });
          });
          continue;
        }

        items.push({ ok: false, type, code: "invalid_operation", message: `Unsupported operation type: ${type}` });
      } catch (error) {
        const collision = error instanceof Error && "code" in error && error.code === "EEXIST";
        const message = collision ? "An item with this name already exists" : error instanceof Error ? error.message : "Operation failed";
        items.push({ ok: false, type, code: collision ? "file_exists" : "operation_failed", message });
      }
    }

    const events = fileSessions.listWorkspaceEvents(workspace.id, Number.MAX_SAFE_INTEGER);
    return jsonResponse({ items, cursor: events.cursor });
  });

  addRoute(routes, "GET", "/workspace/:id/files/links", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    return jsonResponse({ links: await readProjectFileLinks(workspace.path) });
  });
  addRoute(routes, "POST", "/workspace/:id/files/links", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    await requireApproval(ctx, { workspaceId: workspace.id, action: "workspace.file.write", summary: "Update linked project files", paths: [join(workspace.path, ".legalwork", "project-file-links.json")] });
    if (body.remove === true && typeof body.id === "string") {
      const links = await updateProjectFileLinks(workspace.path, links => links.filter(link => link.id !== body.id));
      announceSyncChange(config, "files", { kind: "files", workspaceId: workspace.id });
      return jsonResponse({ links });
    }
    const parsed = projectFileLinkSchema.safeParse({ ...body, id: body.id ?? randomUUID(), createdAt: Date.now() });
    if (!parsed.success) throw new ApiError(400, "invalid_payload", "Invalid project file link");
    await nestedClients.assert(workspace.path, parsed.data.folder);
    const links = await updateProjectFileLinks(workspace.path, async links => {
      await projectFileParent(workspaceContentPath(workspace), parsed.data.folder);
      const duplicate = links.find(link => link.folder === parsed.data.folder && link.source.projectId === parsed.data.source.projectId && link.source.workspaceId === parsed.data.source.workspaceId && link.source.path === parsed.data.source.path && link.source.connectionId === parsed.data.source.connectionId);
      const id = typeof body.id === "string" ? body.id : duplicate?.id ?? parsed.data.id;
      if (typeof body.id === "string" && !links.some(link => link.id === id)) throw new ApiError(404, "not_found", "Link no longer exists");
      return [...links.filter(link => link.id !== id), { ...parsed.data, id }];
    });
    // Windows showing this project's files re-read its links (live-subscriptions).
    announceSyncChange(config, "files", { kind: "files", workspaceId: workspace.id });
    return jsonResponse({ links });
  });
  addRoute(routes, "POST", "/workspace/:id/files/import", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const source = projectFileSourceSchema.optional().safeParse(body.source);
    if (!source.success || typeof body.path !== "string" || typeof body.dataBase64 !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.dataBase64)) throw new ApiError(400, "invalid_payload", "Invalid project file import");
    const parsedPath = projectFilePath.safeParse(body.path);
    if (!parsedPath.success) throw new ApiError(400, "invalid_path", "Invalid destination file");
    const path = parsedPath.data;
    await nestedClients.assert(workspace.path, path);
    if (source.data && isViewFile(source.data.path) && !isViewFile(path)) throw new ApiError(400, "invalid_view_path", "Dashboard copies keep the .view.json extension.");
    await requireApproval(ctx, { workspaceId: workspace.id, action: "workspace.file.write", summary: `Copy ${source.data?.name ?? path} into this project`, paths: [resolveProjectFile(workspace, path)] });
    let bytes = Buffer.from(body.dataBase64, "base64");
    if (isViewFile(path)) {
      try { bytes = Buffer.from(copyViewFile(bytes)); }
      catch (error) { throw new ApiError(400, "invalid_view_import", error instanceof Error ? error.message : "Invalid dashboard file."); }
    }
    const capture = await beginFileAction(config, ctx, workspace.id, path, "workspace", "Imported");
    const result = await importProjectFile(workspace.path, path, bytes).catch((error: unknown) => { throw fileWriteError(error); }); // 🟡 LAWOSS #545
    await capture?.();
    recordWorkspaceFileEvent(workspace.id, { type: "write", path });
    await recordAudit(workspace.path, { id: shortId(), workspaceId: workspace.id, actor: ctx.actor ?? { type: "remote" }, action: "workspace.file.write", target: resolveProjectFile(workspace, path), summary: source.data ? `Copied saved file from project ${source.data.projectId}: ${source.data.path}` : "Imported a local file", timestamp: Date.now() });
    return jsonResponse({ ok: true, ...result }, 201);
  });

  addRoute(routes, "GET", "/workspace/:id/files/content", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const relativePath = normalizeProjectFileReference(workspace, requested, { allowSubdirs: true });
    if (!isSupportedWorkspaceTextFilePath(relativePath)) {
      throw new ApiError(400, "invalid_path", "Only supported text artifact files can be read inline");
    }

    const absPath = await readable(ctx, workspace.path, relativePath);
    if (!(await exists(absPath))) {
      throw new ApiError(404, "file_not_found", "File not found");
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new ApiError(404, "file_not_found", "File not found");
    }

    const maxBytes = FILE_SESSION_MAX_FILE_BYTES;
    if (info.size > maxBytes) {
      throw new ApiError(413, "file_too_large", "File exceeds size limit", { maxBytes, size: info.size });
    }

    // 🟡 LAWOSS: okf.config z Windows (BOM, UTF-16) ako v CLI OKF; ostatné súbory UTF-8 ako doteraz.
    const content = await readWorkspaceText(absPath);
    return jsonResponse({ path: relativePath, content, bytes: info.size, updatedAt: info.mtimeMs });
  });

  addRoute(routes, "GET", "/workspace/:id/files/stat", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const relativePath = normalizeWorkspaceRelativePath(requested, { allowSubdirs: true });
    const absPath = await readable(ctx, workspace.path, relativePath);
    if (!(await exists(absPath))) {
      return jsonResponse({ ok: true, path: relativePath, exists: false });
    }
    const info = await stat(absPath);
    return jsonResponse({
      ok: true,
      path: relativePath,
      exists: true,
      fileId: createHash("sha256").update(await canonicalFilePath(absPath)).digest("hex"),
      kind: info.isFile() ? "file" : info.isDirectory() ? "dir" : "other",
      size: info.size,
      updatedAt: info.mtimeMs,
    });
  });

  addRoute(routes, "POST", "/workspace/:id/files/filename-search", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const input = storageFilenameSearchSchema.safeParse(await readJsonBody(ctx.request));
    if (!input.success) throw new ApiError(400, "invalid_file_search", "Enter a filename or path to search for.");
    const root = await canonicalFilePath(workspaceContentPath(workspace));
    return jsonResponse(await searchFilenames({
      async list(path) {
        const directory = await canonicalFilePath(resolve(root, path));
        if (!within(root, directory) || path.split("/").some(part => part.startsWith(".")))
          throw new ApiError(403, "file_access_denied", "Choose a folder inside the project's documents.");
        const entries = await readdir(directory, { withFileTypes: true });
        // 🟡 LAWOSS #264: a folder of another client registered inside this one stays out of the search.
        const hidden = new Set(await Promise.all(entries.map(async entry => entry.isDirectory() && await nestedClients.inside(workspace.path, join(directory, entry.name)) ? entry.name : "")));
        return { entries: entries.filter(entry => !hidden.has(entry.name) && !entry.name.startsWith(".") && !entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()))
          .sort((a, b) => fileNameCollator.compare(a.name, b.name))
          .map(entry => ({ name: entry.name, path: path ? `${path}/${entry.name}` : entry.name,
            kind: entry.isDirectory() ? "folder" : "file", size: null, modifiedAt: null })) };
      },
    }, input.data, root, ctx.request.signal));
  });

  addRoute(routes, "GET", "/workspace/:id/files/list", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    // An empty path lists the workspace root; normalizeWorkspaceRelativePath rejects it.
    const relativePath = requested ? normalizeWorkspaceRelativePath(requested, { allowSubdirs: true }) : "";
    // Validate canonical containment before inspecting or enumerating a selected folder.
    const scopedPath = await resolveWithinRoot(workspace.path, relativePath || ".");
    const absPath = await readable(ctx, workspace.path, relativePath || ".", true);
    if (!(await exists(absPath))) {
      throw new ApiError(404, "dir_not_found", "Directory not found");
    }
    const requestedBoundary = ctx.url.searchParams.get("within");
    const within = requestedBoundary === null ? undefined : requestedBoundary.trim()
      ? normalizeWorkspaceRelativePath(requestedBoundary.trim(), { allowSubdirs: true }) : "";
    const boundary = within === undefined ? undefined : await realpath(await resolveWithinRoot(workspace.path, within || "."));
    if (boundary) await resolveWithinRoot(boundary, scopedPath);
    const info = await stat(scopedPath);
    if (!info.isDirectory()) {
      throw new ApiError(400, "invalid_path", "Path must point to a directory");
    }

    const dirents = await readdir(scopedPath, { withFileTypes: true });
    // LAWOSS: only inspect requested root names if the full listing cannot be truncated.
    // Otherwise keep the original page so a card outside the first page stays invisible.
    const hints = !relativePath && dirents.length <= FILE_LIST_MAX_ENTRIES
      ? new Set(ctx.url.searchParams.getAll("rootNameHint")) : undefined;
    const candidates = hints?.size ? dirents.filter(entry => hints.has(entry.name)) : dirents;
    // Background scans must not evict visible folders or repeatedly rebuild macOS FSEvents streams.
    if (ctx.url.searchParams.get("watch") !== "false") {
      watchListedFolder(scopedPath, () => announceSyncChange(config, "files", { kind: "files", workspaceId: workspace.id, path: relativePath }));
    }
    type DirectoryEntry = { name: string; path: string; kind: "file" | "dir"; empty?: boolean; size?: number; updatedAt?: number };
    const entries = (
      await Promise.all(
        candidates.map(async (dirent): Promise<DirectoryEntry | null> => {
          const entryPath = relativePath ? `${relativePath}/${dirent.name}` : dirent.name;
          try {
            const entryAbsolute = await resolveWithinRoot(workspace.path, entryPath);
            if (boundary) await resolveWithinRoot(boundary, entryAbsolute);
            const entryInfo = await stat(await readable(ctx, workspace.path, entryPath));
            if (entryInfo.isDirectory()) {
              let empty: boolean | undefined;
              try {
                const directory = await opendir(join(absPath, dirent.name));
                try { empty = await directory.read() === null; }
                finally { await directory.close(); }
              } catch { /* An unreadable directory is not known to be empty. */ }
              return { name: dirent.name, path: entryPath, kind: "dir", empty };
            }
            if (entryInfo.isFile()) {
              return { name: dirent.name, path: entryPath, kind: "file", size: entryInfo.size, updatedAt: entryInfo.mtimeMs };
            }
          } catch {
            // Broken symlinks and entries deleted mid-listing just drop out.
          }
          return null;
        }),
      )
    ).filter((entry): entry is DirectoryEntry => entry !== null);

    entries.sort((left, right) => (
      left.kind === right.kind
        ? fileNameCollator.compare(left.name, right.name)
        : left.kind === "dir" ? -1 : 1
    ));

    const truncated = entries.length > FILE_LIST_MAX_ENTRIES;
    return jsonResponse({
      path: relativePath, ...(within === undefined ? {} : { enforcedWithin: within }),
      entries: truncated ? entries.slice(0, FILE_LIST_MAX_ENTRIES) : entries,
      truncated,
    });
  });

  addRoute(routes, "GET", "/workspace/:id/files/raw", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const fromWorkspace = isAbsolute(requested) ? relative(workspace.path, requested) : requested;
    const insideWorkspace = fromWorkspace !== ".." && !fromWorkspace.startsWith(`..${sep}`) && !isAbsolute(fromWorkspace);
    const relativePath = normalizeWorkspaceRelativePath(insideWorkspace ? fromWorkspace : requested, { allowSubdirs: true });
    const source = async (root: string) => {
      const absPath = await readable(ctx, root, relativePath);
      const info = (await exists(absPath)) ? await stat(absPath) : null;
      if (!info?.isFile()) throw new ApiError(404, "file_not_found", "File not found");
      return { absPath, info };
    };
    let { absPath, info } = await source(workspace.path);
    // The XLSX editor expands a compressed workbook into several in-memory representations.
    if (options.beforeLargeWorkbook && /\.xlsx$/i.test(relativePath) && info.size >= 1024 * 1024) {
      const { signal } = ctx.request;
      await options.beforeLargeWorkbook(signal).catch(() => { /* Memory relief is best effort. */ });
      signal.throwIfAborted();
      // Recheck authorisation and stream metadata after the engine's bounded idle probe.
      const current = await source((await resolveWorkspace(config, ctx.params.id)).path);
      if (current.absPath !== absPath) throw new ApiError(409, "conflict", "File location changed before download");
      info = current.info;
    }

    const headers = new Headers();
    headers.set("Content-Type", contentTypeForPath(relativePath));
    headers.set("Content-Length", String(info.size));
    headers.set("Content-Disposition", fileContentDisposition("inline", basename(relativePath)));
    headers.set("X-LegalWork-Updated-At", String(info.mtimeMs));
    const stream = Readable.toWeb(createReadStream(absPath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  addRoute(routes, "POST", "/workspace/:id/files/copy", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const source = normalizeProjectFileReference(workspace, typeof body.path === "string" ? body.path : "", { allowSubdirs: true });
    const target = normalizeProjectFileReference(workspace, typeof body.targetPath === "string" ? body.targetPath : "", { allowSubdirs: true });
    const from = resolveWorkspaceFile(workspace, source), to = resolveWorkspaceFile(workspace, target);
    for (const path of [from.path, to.path]) await nestedClients.assert(workspace.path, path); // 🟡 LAWOSS #264
    await requireApproval(ctx, { workspaceId: workspace.id, action: "workspace.file.write", summary: `Create ${target} from ${source}`, paths: [resolveProjectFile(workspace, target)] });
    const capture = await beginFileAction(config, ctx, workspace.id, target, "workspace", "Copied");
    let result;
    try {
      if (isViewFile(source)) {
        if (!isViewFile(target)) throw new ApiError(400, "invalid_view_path", "Dashboard copies keep the .view.json extension.");
        const bytes = await workspaceViewFiles(from.root).read(from.relativePath);
        result = await importProjectFile(to.root, to.relativePath, copyViewFile(bytes, undefined, true));
      } else result = await keepWorkspaceCopy(from.root, from.relativePath, to.relativePath, to.root);
    }
    catch (error) { throw providerError(error); }
    await capture?.();
    recordWorkspaceFileEvent(workspace.id, { type: "write", path: target });
    await recordAudit(workspace.path, {
      id: shortId(), workspaceId: workspace.id, actor: ctx.actor ?? { type: "remote" },
      action: "workspace.file.write", target: resolveProjectFile(workspace, target), summary: `Copied ${source} to ${target}`, timestamp: Date.now(),
    });
    return jsonResponse({ ok: true, ...result, path: to.reference }, 201);
  });

  addRoute(routes, "POST", "/workspace/:id/files/raw", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const binary = ctx.request.headers.get("content-type")?.split(";")[0] === "application/octet-stream";
    const body = binary ? {
      path: ctx.url.searchParams.get("path"),
      baseUpdatedAt: ctx.url.searchParams.has("baseUpdatedAt") ? Number(ctx.url.searchParams.get("baseUpdatedAt")) : undefined,
      force: ctx.url.searchParams.get("force") === "true", createOnly: ctx.url.searchParams.get("createOnly") === "true",
      dataBase64: undefined,
    } : await readJsonBody(ctx.request);
    const requestedPath = String(body.path ?? "");
    const relativePath = normalizeProjectFileReference(workspace, requestedPath, { allowSubdirs: true });
    if (!binary && typeof body.dataBase64 !== "string") {
      throw new ApiError(400, "invalid_payload", "dataBase64 must be a string");
    }
    let bytes: Buffer | undefined;
    try {
      if (typeof body.dataBase64 === "string") bytes = Buffer.from(body.dataBase64, "base64");
    } catch {
      throw new ApiError(400, "invalid_payload", "dataBase64 is invalid");
    }
    const baseUpdatedAtRaw = body.baseUpdatedAt;
    const baseUpdatedAt =
      typeof baseUpdatedAtRaw === "number" && Number.isFinite(baseUpdatedAtRaw) ? baseUpdatedAtRaw : null;
    const force = body.force === true;
    const absPath = await resolveSafeChildPath(workspace.path, relativePath);
    const captureDocument = await beginDocumentCapture(config, ctx, workspace.id, relativePath);
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "workspace.file.write",
      summary: `Write ${relativePath}`,
      paths: [absPath],
    });

    return withFileWriteLock(absPath, async () => {
      await recheckWorkspaceFilePath(workspace.path, relativePath, absPath);
      const before = (await exists(absPath)) ? await stat(absPath) : null;
      if (before && !before.isFile()) {
        throw new ApiError(400, "invalid_path", "Path must point to a file");
      }
      if (body.createOnly === true && before) throw new ApiError(409, "file_exists", "A file already exists at this path. Choose a new filename.");
      const beforeUpdatedAt = before ? before.mtimeMs : null;
      if (!force && beforeUpdatedAt !== null && baseUpdatedAt !== null && beforeUpdatedAt !== baseUpdatedAt) {
        throw new ApiError(409, "conflict", "File changed since it was loaded", { baseUpdatedAt, currentUpdatedAt: beforeUpdatedAt });
      }

      await ensureDir(dirname(absPath));
      if (bytes) {
        const content = bytes;
        await atomicWrite(absPath, file => file.writeFile(content), { signal: ctx.request.signal });
      } else {
        await atomicWrite(absPath, file => receiveRequestFile(ctx.request, file, PDF_MAX_BYTES), { mode: 0o600, signal: ctx.request.signal });
      }
      const after = await statWithAdvancedMtime(absPath, beforeUpdatedAt); // 🟡 LAWOSS: Windows granularita času
      const revision = fileRevision(after);
      recordWorkspaceFileEvent(workspace.id, { type: "write", path: relativePath, revision });
      await recordAudit(workspace.path, {
        id: shortId(),
        workspaceId: workspace.id,
        actor: ctx.actor ?? { type: "remote" },
        action: "workspace.file.write",
        target: absPath,
        summary: `Wrote ${relativePath}`,
        timestamp: Date.now(),
      });
      await captureDocument?.(before, after);
      return jsonResponse({ ok: true, path: relativePath, bytes: after.size, updatedAt: after.mtimeMs, revision });
    }).catch((error: unknown) => { throw fileWriteError(error); }); // 🟡 LAWOSS #545
  });

  addRoute(routes, "POST", "/workspace/:id/files/content", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);

    const requestedPath = String(body.path ?? "");
    const relativePath = normalizeProjectFileReference(workspace, requestedPath, { allowSubdirs: true });
    if (!isSupportedWorkspaceTextFilePath(relativePath)) {
      throw new ApiError(400, "invalid_path", "Only supported text artifact files can be edited inline");
    }

    if (typeof body.content !== "string") {
      throw new ApiError(400, "invalid_payload", "content must be a string");
    }
    if (body.expectedContent !== undefined && body.expectedContent !== null && typeof body.expectedContent !== "string") {
      throw new ApiError(400, "invalid_payload", "expectedContent must be text or null");
    }
    // Zúženie typu prežije aj uzáver zámku zápisu (withFileWriteLock).
    const expectedContent = typeof body.expectedContent === "string" ? body.expectedContent : body.expectedContent === null ? null : undefined;
    const content = body.content;
    const bytes = Buffer.byteLength(content, "utf8");
    const maxBytes = FILE_SESSION_MAX_FILE_BYTES;
    if (bytes > maxBytes) {
      throw new ApiError(413, "file_too_large", "File exceeds size limit", { maxBytes, size: bytes });
    }

    const baseUpdatedAtRaw = body.baseUpdatedAt;
    const baseUpdatedAt =
      typeof baseUpdatedAtRaw === "number" && Number.isFinite(baseUpdatedAtRaw) ? baseUpdatedAtRaw : null;
    const force = body.force === true;
    // The text the editor loaded: a file changed since (a colleague's edit
    // synced in, say) is merged with it, as project sync merges notes.
    const baseContent = typeof body.baseContent === "string" ? body.baseContent : null;

    const absPath = await resolveSafeChildPath(workspace.path, relativePath);

    const captureDocument = await beginDocumentCapture(config, ctx, workspace.id, relativePath);
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "workspace.file.write",
      summary: `Write ${relativePath}`,
      paths: [absPath],
    });

    return withFileWriteLock(absPath, async () => {
      const before = (await exists(absPath)) ? await stat(absPath) : null;
      if (before && !before.isFile()) {
        throw new ApiError(400, "invalid_path", "Path must point to a file");
      }
      if (body.createOnly === true && before) throw new ApiError(409, "file_exists", "A file already exists at this path. Choose a new filename.");
      const beforeUpdatedAt = before ? before.mtimeMs : null;
      let written = content;
      let merged = false;
      // Synced files and coarse filesystem clocks can retain the loaded mtime.
      // When the editor supplies its base text, compare the actual bytes too.
      const current = !force && before && baseContent !== null ? await readFile(absPath, "utf8") : null;
      const changed = (baseUpdatedAt !== null && beforeUpdatedAt !== baseUpdatedAt)
        || (current !== null && current !== baseContent);
      if (!force && beforeUpdatedAt !== null && changed) {
        const combined = current === null || baseContent === null || !mergeableText(relativePath) ? null : mergeText(baseContent, content, current);
        if (combined === null) {
          throw new ApiError(409, "conflict", "File changed since it was loaded", {
            baseUpdatedAt,
            currentUpdatedAt: beforeUpdatedAt,
            // Changed in the same place: the editor asks which version to keep.
            ...(current === null ? {} : { reason: "overlap", current: { content: current, updatedAt: beforeUpdatedAt } }),
          });
        }
        written = combined;
        merged = combined !== content;
      }

      await recheckWorkspaceFilePath(workspace.path, relativePath, absPath);
      await writeConditionalText(workspace.path, join(workspace.path, relativePath), written, expectedContent, ctx.request.signal);
      const after = await statWithAdvancedMtime(absPath, beforeUpdatedAt); // 🟡 LAWOSS: Windows granularita času
      const revision = fileRevision(after);

      recordWorkspaceFileEvent(workspace.id, {
        type: "write",
        path: relativePath,
        revision,
      });

      await recordAudit(workspace.path, {
        id: shortId(),
        workspaceId: workspace.id,
        actor: ctx.actor ?? { type: "remote" },
        action: "workspace.file.write",
        target: absPath,
        summary: `Wrote ${relativePath}`,
        timestamp: Date.now(),
      });

      await captureDocument?.(before, after);
      return jsonResponse({
        ok: true,
        path: relativePath,
        bytes: Buffer.byteLength(written, "utf8"),
        updatedAt: after.mtimeMs,
        revision,
        ...(merged ? { merged: true, content: written } : {}),
      });
    }).catch((error: unknown) => { throw fileWriteError(error); }); // 🟡 LAWOSS #545
  });
}
