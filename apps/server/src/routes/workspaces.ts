import { rebindNativeProjectReceipt } from "../engine-project.js";
import { isProjectTemplateLocale } from "../project-schema.js";
import { rebaseWorkspaceMemoryAuthority } from "../lawoss/workspace-reconnect-memory.js";
import { rebindWorkspaceSessions } from "../lawoss/workspace-session-rebind.js";
import { serializeWorkspaceMutation } from "../lawoss/workspace-registry-lock.js";
import { withClientSettingsState } from "../lawoss/unreadable-client-settings.js"; // 🟡 LAWOSS #554
import { historicalWorkspaceSessions } from "../lawoss/workspace-history-sessions.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { localProjectIdForContent, markLocalProjectPublished, prepareLocalProject, projectHome, recoverLocalProject, workspaceContentPath } from "../project-storage.js";
import { prepareManagedCoreLibrary } from "../managed-core-library.js";
import { validateProjectReferences, projectReferenceOptions } from "../back-office/project-references.js";
import type { registerProjectFolderRoutes } from "./project-folders.js";
import { mkdir, readFile, rename, rm, writeFile, lstat } from "node:fs/promises";
import { realpath } from "../lawoss/canonical-path.js";
import { basename, dirname, resolve, isAbsolute, relative, sep } from "node:path";
import { canonicalFilePath, withFileWriteLock } from "../file-write-lock.js";
import { recordAudit } from "../audit.js";
import { readProjectTemplates, saveProjectTemplates, localizeProjectTemplates, projectFieldsFromTemplate } from "../project-templates.js";
import { projectRecordReferenceSchema, withProjectMatters } from "../project-schema.js";
import { ApiError } from "../errors.js";
import { inheritWorkspaceOpencodeConnection } from "../opencode-connection.js";
import type { ProjectField } from "@legalwork/types/workspace";
import type { ServerConfig, TokenScope, WorkspaceInfo } from "../types.js";
import { commitRegisteredEngineProjects } from "../project-engine-registration.js";
import { forgetCloudFolderAnswers } from "../cloud-folder.js";
import { ensureDir, exists, shortId } from "../utils.js";
import { ensureWorkspaceFiles } from "../workspace-init.js";
import { workspaceIdForPath } from "../workspaces.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";
import { initializeProjectFields, parseProjectFields, createDefaultProjectFolder, defaultProjectRoot, readProjectDetails, updateProjectDetails, updateProjectFieldValues } from "../project-store.js";
import { WikiStore } from "../wiki/store.js";
import { revokeWikiProjectEverywhere } from "../wiki/project-access.js";
import { assertProjectFolderIndependent } from "../wiki/workspace-safety.js";

type JsonResponse = (data: unknown, status?: number) => Response;
type ReadJsonBody = (request: Request) => Promise<Record<string, unknown>>;
type ParseOptionalBoolean = (value: string | null, name: string) => boolean | undefined;

interface RegisterWorkspaceRoutesOptions {
  projectFolders?: ReturnType<typeof registerProjectFolderRoutes>;
  routes: Route[];
  config: ServerConfig;
  onWorkspacesChanged: () => void;
  onClientFolderAdded?: (workspace: WorkspaceInfo) => void;
  jsonResponse: JsonResponse;
  readJsonBody: ReadJsonBody;
  readJsonBodyLimited: (request: Request, maxBytes: number) => Promise<Record<string, unknown>>;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
  readOptionalJsonBody: ReadJsonBody;
  parseOptionalBoolean: ParseOptionalBoolean;
  ensureWritable: (config: ServerConfig) => void;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  serializeWorkspace: (workspace: ServerConfig["workspaces"][number]) => unknown;
  // LAWOSS (#367): activation is navigation in v2 and touches no engine location; the opened client
  // enters the MCP budget on its first location request (server.ts admitEngineMcp).
  /** Project sync (project-sync.ts) hears about local edits it has to carry to the firm. */
  onProjectDetailsSaved: (workspaceId: string, before: ProjectField[], after: ProjectField[]) => Promise<void>;
  onProjectRenamed: (workspaceId: string, name: string) => Promise<void>;
  onProjectRemoved: (workspaceId: string) => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: unknown, key: string): string {
  if (!isRecord(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

function ensurePlainObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  return value;
}

async function readServerConfigFile(configPath: string): Promise<Record<string, unknown>> {
  if (!(await exists(configPath))) {
    return {};
  }

  try {
    const raw = await readFile(configPath, "utf8");
    return ensurePlainObject(JSON.parse(raw));
  } catch (error) {
    throw new ApiError(422, "invalid_json", "Failed to parse server config", {
      path: configPath,
      error: String(error),
    });
  }
}

function serializeWorkspaceConfigEntry(workspace: WorkspaceInfo): Record<string, unknown> {
  return {
    id: workspace.id, path: workspace.path, name: workspace.name,
    ...(workspace.appFilesStorageKey ? { appFilesStorageKey: workspace.appFilesStorageKey } : {}),
    ...(workspace.previousPaths?.length ? { previousPaths: workspace.previousPaths, previousSessionIds: workspace.previousSessionIds ?? [] } : {}),
    ...(workspace.contentPath ? { contentPath: workspace.contentPath } : {}),
    ...(workspace.previousPath ? { previousPath: workspace.previousPath } : {}),
    preset: workspace.preset, workspaceType: "local",
    ...(workspace.directory ? { directory: workspace.directory } : {}),
    ...(workspace.displayName ? { displayName: workspace.displayName } : {}),
    appFiles: workspace.appFiles === "outside" ? "outside" : "inside",
    ...(workspace.sandboxBackend ? { sandboxBackend: workspace.sandboxBackend } : {}),
    ...(workspace.sandboxRunId ? { sandboxRunId: workspace.sandboxRunId } : {}),
    ...(workspace.sandboxContainerName ? { sandboxContainerName: workspace.sandboxContainerName } : {}),
  };
}

export async function persistServerWorkspaceState(config: ServerConfig, published = config.workspaces): Promise<boolean> {
  const configPath = config.configPath?.trim() ?? "";
  if (!configPath) return false;

  return withFileWriteLock(configPath, async () => {
    const parsed = await readServerConfigFile(configPath);
    const next = {
      ...parsed,
      workspaces: [
        ...config.workspaces.map(serializeWorkspaceConfigEntry),
        ...(Array.isArray(parsed.workspaces) ? parsed.workspaces.filter(entry => isRecord(entry) && entry.workspaceType === "remote") : []),
      ],
      authorizedRoots: Array.from(new Set(config.authorizedRoots.map((root) => resolve(root)))),
    };

    await ensureDir(dirname(configPath));
    const tmpPath = `${configPath}.tmp.${shortId()}`;
    try {
      await writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
      await rename(tmpPath, configPath);
      for (const workspace of published) await markLocalProjectPublished(workspace);
      return true;
    } finally {
      try {
        await rm(tmpPath);
      } catch {
        // ignore
      }
    }
  });
}

/**
 * Register a local project folder and persist the registry. New projects the
 * user creates come first; projects arriving through sync are added last, so
 * they never take over the active project.
 */
export async function registerLocalProject(
  config: ServerConfig,
  input: {
    folderPath: string;
    id?: string;
    name: string;
    preset: string;
    projectFields?: ReturnType<typeof parseProjectFields> | null;
    position?: "first" | "last";
    registerExisting?: boolean;
    appFiles?: "inside" | "outside";
    /** LAWOSS: another client of the same batch follows; the engine settings are published once, after the last one. */
    deferPublication?: boolean;
  },
): Promise<{ workspace: WorkspaceInfo; persisted: boolean }> {
  if (config.projectStorageMigrating) throw new ApiError(503, "project_storage_migrating", "Project storage is being upgraded. Retry when startup finishes.");
  return serializeWorkspaceMutation(config, async () => {
    const workspacePath = resolve(input.folderPath);
    // A newly chosen or re-added folder may sit under a sync root set up since the last check.
    forgetCloudFolderAnswers();
    await assertProjectFolderIndependent(workspacePath, await new WikiStore(config).list({ registrationsOnly: true }));
    const registered = config.workspaces.find((entry) => resolve(entry.path) === workspacePath);
    const pathId = workspaceIdForPath(workspacePath);
    const pathIdTaken = config.workspaces.some(entry => entry.id === pathId);
    const workspaceId = registered?.id ?? input.id ?? (pathIdTaken ? workspaceIdForPath(`${workspacePath}::${shortId()}`) : pathId);
    const storagePathTaken = config.workspaces.some(entry => entry.path !== workspacePath && resolve(entry.previousPaths?.[0] ?? entry.path) === workspacePath);
    const appFilesStorageKey = registered?.appFilesStorageKey ?? (!registered && (pathIdTaken || storagePathTaken) ? `${workspacePath}::${workspaceId}` : undefined);
    if ((input.appFiles === "outside" || registered?.appFiles === "outside") && !input.registerExisting) {
      throw new ApiError(400, "invalid_payload", "outside app files require an existing directory");
    }
    if (input.registerExisting) {
      try {
        if (!isAbsolute(input.folderPath) || !(await lstat(workspacePath)).isDirectory() || await realpath(workspacePath) !== workspacePath) {
          throw new Error("Not a canonical existing directory");
        }
      } catch {
        throw new ApiError(400, "invalid_payload", "registerExisting requires an existing canonical directory");
      }
    } else {
      await ensureDir(workspacePath);
      await prepareManagedCoreLibrary(config);
      await ensureWorkspaceFiles(workspacePath, input.preset);
      if (input.projectFields) await initializeProjectFields(workspacePath, input.projectFields);
    }

    const displayName = registered?.displayName?.trim() || undefined;
    const appFiles = input.appFiles ?? registered?.appFiles ?? "inside";
    const workspace: WorkspaceInfo = {
      id: workspaceId,
      name: displayName ?? input.name,
      path: workspacePath,
      preset: input.preset,
      workspaceType: "local",
      appFiles,
      ...(appFilesStorageKey ? { appFilesStorageKey } : {}),
      ...(registered?.previousPaths?.length ? { previousPaths: registered.previousPaths, previousSessionIds: registered.previousSessionIds ?? [] } : {}),
      ...(displayName ? { displayName } : {}),
      ...inheritWorkspaceOpencodeConnection(config),
    };
  const previous = config.workspaces.find(entry => entry.id === workspace.id);
  if (previous && (previous.workspaceType !== workspace.workspaceType || (previous.directory || previous.path) !== workspace.path)) revokeWikiProjectEverywhere(config, workspace.id);
    const others = config.workspaces.filter((entry) => entry.id !== workspace.id);
    config.workspaces = input.position === "last" ? [...others, workspace] : [workspace, ...others];
    if (!config.authorizedRoots.some((root) => resolve(root) === workspacePath)) {
      config.authorizedRoots = [...config.authorizedRoots, workspacePath];
    }
    const persisted = await commitRegisteredEngineProjects(config, () => persistServerWorkspaceState(config, [workspace]), workspace, { defer: input.deferPublication });
    return { workspace, persisted };
  });
}

/** Allocate the same local layout for UI, assistant and sync-created projects. */
export async function createLocalProjectFolder(config: ServerConfig, name: string): Promise<{ folderPath: string; id?: string }> {
  if (config.projectStorageMigrating) throw new ApiError(503, "project_storage_migrating", "Project storage is being upgraded. Retry when startup finishes.");
  // 🟡 LAWOSS: without upstream project storage a new client folder goes under the host Documents root.
  if (!config.projectsDirectory) return { folderPath: await createDefaultProjectFolder(name, defaultProjectRoot(config.lawossProjectsRoot)) };
  const id = `ws_${randomUUID().replaceAll("-", "")}`;
  const folderPath = join(projectHome(config, id), "files");
  await mkdir(folderPath, { recursive: true, mode: 0o700 });
  return { folderPath, id };
}

/** Change a workspace's display name and persist the registry; false when there is no such workspace. */
export async function renameRegisteredWorkspace(config: ServerConfig, id: string, displayName: string | undefined): Promise<boolean> {
  return serializeWorkspaceMutation(config, async () => {
    if (!config.workspaces.some((entry) => entry.id === id)) return false;
    config.workspaces = config.workspaces.map((entry) =>
      entry.id === id ? { ...entry, displayName, name: displayName ?? entry.name } : entry,
    );
    await commitRegisteredEngineProjects(config, () => persistServerWorkspaceState(config));
    return true;
  });
}

/** Take a workspace out of the registry (its folder stays) and persist it. */
export const unregisterWorkspace = (config: ServerConfig, workspace: WorkspaceInfo) => unregisterWorkspaces(config, [workspace]);

/** Take workspaces out of the registry (their folders stay): one write, one engine update. */
export async function unregisterWorkspaces(config: ServerConfig, workspaces: WorkspaceInfo[]): Promise<{ deleted: boolean; persisted: boolean }> {
  // LAWOSS: registry changes are serialized (lawoss/workspace-registry-lock.ts).
  return serializeWorkspaceMutation(config, async () => {
  const registered = workspaces.filter((workspace) => config.workspaces.some((entry) => entry.id === workspace.id));
  for (const workspace of workspaces) revokeWikiProjectEverywhere(config, workspace.id);
  config.workspaces = config.workspaces.filter((entry) => !workspaces.some((workspace) => workspace.id === entry.id));
  if (registered.length > 0) forgetCloudFolderAnswers();
  // Only remove exact matches; authorizedRoots can contain broader entries.
  const roots = registered.filter((workspace) => workspace.workspaceType === "local").map((workspace) => resolve(workspace.path));
  if (roots.length > 0) config.authorizedRoots = config.authorizedRoots.filter((root) => !roots.includes(resolve(root)));
  const persisted = await commitRegisteredEngineProjects(config, () => persistServerWorkspaceState(config));
  return { deleted: registered.length > 0, persisted };
  });
}

export function registerWorkspaceRoutes(options: RegisterWorkspaceRoutesOptions): void {
  const {
    routes,
    config,
    onWorkspacesChanged,
    jsonResponse,
    readJsonBody,
    readJsonBodyLimited,
    requireClientScope,
    readOptionalJsonBody,
    parseOptionalBoolean,
    ensureWritable,
    resolveWorkspace,
    serializeWorkspace,
    onProjectDetailsSaved,
    onProjectRenamed,
    onProjectRemoved,
  } = options;

  const registeredWorkspace = (id: string): WorkspaceInfo => {
    const workspaceId = id.trim();
    const aliasWorkspaceId = workspaceId.startsWith("rem_") ? workspaceId.slice("rem_".length) : "";
    const workspace =
      config.workspaces.find((entry) => entry.id === workspaceId) ??
      (aliasWorkspaceId ? config.workspaces.find((entry) => entry.id === aliasWorkspaceId) : undefined);
    if (!workspace) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found");
    }
    return workspace;
  };
  const resolveWorkspaceForRegistry = async (id: string): Promise<WorkspaceInfo> => {
    const workspace = registeredWorkspace(id);
    return resolveWorkspace(config, id);
  };

  addRoute(routes, "POST", "/workspaces/remote", "host", () => {
    throw new ApiError(410, "remote_workspaces_retired", "Remote agent workspaces are no longer supported. Saved connection settings remain preserved in their original configuration.");
  });

  // Native folder picker, provided by the desktop app hosting the server.
  // The Office task pane's webview cannot open OS dialogs itself, so it asks
  // the server (running inside the desktop app) to show one. Standalone
  // servers report supported: false and clients fall back to a typed path.
  addRoute(routes, "POST", "/workspaces/pick-folder", "host", async (ctx) => {
    const picker = config.pickDirectory;
    if (!picker) {
      return jsonResponse({ supported: false, path: null });
    }
    const body = await readOptionalJsonBody(ctx.request);
    const title = readStringField(body, "title") || undefined;
    const defaultPath = readStringField(body, "defaultPath") || undefined;
    const returnFocusTo = readStringField(body, "returnFocusTo") || undefined;
    const path = await picker({ title, defaultPath, returnFocusTo, existingOnly: body.existingOnly === true });
    return jsonResponse({ supported: true, path: path ?? null });
  });

  // Serialize recovery and check the expected path inside the lock.
  addRoute(routes, "POST", "/workspace/:id/reconnect", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const run = serializeWorkspaceMutation(config, async () => {
      const previous = config.workspaces.find((entry) => entry.id === ctx.params.id);
      if (!previous) throw new ApiError(404, "workspace_not_found", "Workspace not found");
      const expectedPath = readStringField(body, "expectedPath");
      const folderPath = readStringField(body, "folderPath");
      if (!expectedPath || expectedPath !== previous.path) throw new ApiError(409, "workspace_changed", "Project folder has changed; refresh before reconnecting");
      try {
        await lstat(previous.path);
        throw new ApiError(409, "project_folder_available", "The original project folder is still present");
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw new ApiError(422, "project_folder_unavailable", "Unable to verify the original folder");
      }
      let destination: string;
      try {
        destination = resolve(folderPath);
        if (!isAbsolute(folderPath) || !(await lstat(destination)).isDirectory() || await realpath(destination) !== destination) throw new Error("Noncanonical directory");
      } catch { throw new ApiError(400, "invalid_payload", "Choose an existing canonical directory"); }
      for (const entry of config.workspaces) {
        if (entry.id === previous.id) continue;
        const canonical = await realpath(entry.path).catch(() => resolve(entry.path));
        if (canonical === destination) throw new ApiError(409, "workspace_already_registered", "Folder belongs to another project");
      }
      if (!config.configPath?.trim()) throw new ApiError(422, "workspace_persistence_failed", "Persistent workspace registry is unavailable");
      let directory = previous.directory;
      if (directory) {
        const child = relative(previous.path, resolve(directory));
        if (isAbsolute(child) || child === ".." || child.startsWith(`..${sep}`)) throw new ApiError(422, "workspace_session_rebind_failed", "Project execution directory escapes its original root");
        directory = resolve(destination, child);
      }
      const captured = await historicalWorkspaceSessions(config, { ...previous, path: destination, previousPaths: [previous.path] }, {}, previous.path);
      const workspace = { ...previous, path: destination, ...(directory ? { directory } : {}), previousPaths: Array.from(new Set([...(previous.previousPaths ?? []), previous.path])), previousSessionIds: Array.from(new Set([...(previous.previousSessionIds ?? []), ...captured.map(session => session.id)])) };
      const beforeWorkspaces = config.workspaces;
      const beforeRoots = config.authorizedRoots;
      let rollbackHost: (() => Promise<void>) | undefined;
      let rollbackSessions: (() => Promise<void>) | undefined;
      let rollbackMemory: (() => Promise<void>) | undefined;
      let rollbackReceipt: (() => Promise<void>) | undefined;
      let persisted = false;
      try {
        rollbackMemory = await rebaseWorkspaceMemoryAuthority(config, previous, destination);
        rollbackSessions = await rebindWorkspaceSessions(config, previous, destination, captured);
        rollbackReceipt = await rebindNativeProjectReceipt(config, previous, workspace);
        rollbackHost = await config.reconnectHostWorkspace?.(workspace, previous);
        // A reconnect keeps the ID. Republish its new directory before admitting engine requests.
        await commitRegisteredEngineProjects(config, async () => {
          config.workspaces = beforeWorkspaces.map((entry) => entry.id === previous.id ? workspace : entry);
          config.authorizedRoots = Array.from(new Set([...beforeRoots.filter(root => resolve(root) !== resolve(previous.path)), destination]));
          await persistServerWorkspaceState(config);
          persisted = true;
        }, workspace, { reconnect: true });
      } catch (error) {
        // A failed publication is retried on admission. The saved move is already durable.
        if (persisted) throw error;
        config.workspaces = beforeWorkspaces;
        config.authorizedRoots = beforeRoots;
        const rollbacks = await Promise.allSettled([rollbackHost?.(), rollbackSessions?.(), rollbackMemory?.(), rollbackReceipt?.()]);
        const failedRollback = rollbacks.find(result => result.status === "rejected");
        if (failedRollback) throw new ApiError(422, "workspace_recovery_rollback_failed", "Project recovery rollback needs attention", { reconciliationRequired: true, workspaceId: previous.id, previousPath: previous.path, destinationPath: destination, sessionIds: captured.map(session => session.id) });
        if (error instanceof ApiError && error.code === "workspace_recovery_rollback_failed") throw error;
        throw new ApiError(422, "workspace_persistence_failed", "Project recovery could not be saved", { error: String(error) });
      } finally {
        if (persisted) onWorkspacesChanged();
      }
      return jsonResponse({ workspace: serializeWorkspace(workspace), persisted: true });
    });
    return run;
  });

  addRoute(routes, "GET", "/workspaces/project-defaults", "host", async () => {
    return jsonResponse({ folderPath: defaultProjectRoot(config.projectsDirectory ?? config.lawossProjectsRoot) });
  });

  addRoute(routes, "GET", "/workspaces/project-templates", "client", async (ctx) => {
    const requested = new URL(ctx.request.url).searchParams.get("language");
    const language = isProjectTemplateLocale(requested) ? requested : "en";
    return jsonResponse(localizeProjectTemplates(await readProjectTemplates(config), language));
  });

  addRoute(routes, "PUT", "/workspaces/project-templates", "host", async (ctx) => {
    ensureWritable(config);
    return jsonResponse(await saveProjectTemplates(config, await readJsonBodyLimited(ctx.request, 2 * 1024 * 1024), (before, after) => validateProjectReferences(config, before, after)));
  });

  addRoute(routes, "GET", "/workspace/:id/project", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    // 🟡 LAWOSS #554: poškodené uložené nastavenia klienta appka ukáže pri klientovi (prehľad aj chat).
    return jsonResponse(await withClientSettingsState(config, workspace.id, await readProjectDetails(workspace.path)));
  });

  addRoute(routes, "PATCH", "/workspace/:id/project", "client", async (ctx) => {
    ensureWritable(config);
    const workspace = await resolveWorkspace(config, ctx.params.id);
    requireClientScope(ctx, "collaborator");
    const before = await readProjectDetails(workspace.path);
    const updated = await updateProjectDetails(workspace.path, await readJsonBodyLimited(ctx.request, 512 * 1024), (before, after) => validateProjectReferences(config, before, after));
    await onProjectDetailsSaved(workspace.id, before.fields, updated.fields);
    return jsonResponse(updated);
  });

  addRoute(routes, "PATCH", "/workspace/:id/project/metadata", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const before = await readProjectDetails(workspace.path);
    const updated = await updateProjectFieldValues(workspace.path, await readJsonBodyLimited(ctx.request, 256 * 1024), (before, after) => validateProjectReferences(config, before, after));
    await onProjectDetailsSaved(workspace.id, before.fields, updated.fields);
    return jsonResponse(updated);
  });

  addRoute(routes, "GET", "/workspace/:id/project/metadata/:fieldId/options", "client", async ctx => {
    requireClientScope(ctx, "viewer");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const field = (await readProjectDetails(workspace.path)).fields.find(field => field.id === ctx.params.fieldId);
    if (field?.type !== "backoffice") throw new ApiError(404, "project_reference_field", "Choose an existing Back Office metadata field.");
    const query = (ctx.url.searchParams.get("query") ?? "").slice(0, 500);
    return jsonResponse(await projectReferenceOptions(config, field, query));
  });

  const createLocalWorkspace = async (ctx: RequestContext, newProjectOnly = false) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    if (body.registerExisting !== undefined && typeof body.registerExisting !== "boolean") {
      throw new ApiError(400, "invalid_payload", "registerExisting must be boolean");
    }
    if (body.appFiles !== undefined && body.appFiles !== "inside" && body.appFiles !== "outside") {
      throw new ApiError(400, "invalid_payload", "appFiles must be inside or outside");
    }
    if (body.appFiles === "outside" && body.registerExisting !== true) {
      throw new ApiError(400, "invalid_payload", "outside app files require an existing directory");
    }
    if (body.registerExisting === true && (body.folderMode === "default" || body.remoteFolders !== undefined || body.projectFields !== undefined || body.initializeFromFolders || body.fromRemoteFolder)) {
      throw new ApiError(400, "invalid_payload", "Existing matter registration cannot initialize project files");
    }
    if (newProjectOnly) {
      requireClientScope(ctx, "collaborator");
      if (Object.keys(body).some((key) => !["name", "templateId", "templateLanguage", "projectFields", "matters"].includes(key)))
        throw new ApiError(400, "invalid_payload", "This endpoint creates a new project folder. Only name, templateId, templateLanguage, projectFields and matters are supported.");
      body.folderMode = "default";
      body.preset = "starter";
    }
    const preparedFolders = await options.projectFolders?.prepare(body.remoteFolders, ctx);
    if (body.fromRemoteFolder && !preparedFolders?.length) throw new ApiError(400, "project_folder_required", "Select a remote folder first.");
    if (body.projectFields !== undefined && body.templateId !== undefined)
      throw new ApiError(400, "invalid_project_template", "Choose either a template or explicit fields.");
    let projectFields = body.projectFields === undefined
      ? await projectFieldsFromTemplate(config, body) : parseProjectFields(body.projectFields);
    if (body.matters !== undefined) {
      const matters = projectRecordReferenceSchema.safeParse(body.matters);
      if (!matters.success) throw new ApiError(400, "invalid_project_metadata", "Choose available matters for the project.");
      projectFields = parseProjectFields(withProjectMatters(projectFields, matters.data, body.templateLanguage === "de" ? "de" : "en"));
    }
    await validateProjectReferences(config, [], projectFields);
    let folderPath = typeof body.folderPath === "string" ? body.folderPath.trim() : "";
    const initializeFromFolders = body.initializeFromFolders === true || body.fromRemoteFolder === true;
    if (initializeFromFolders && !folderPath && !preparedFolders?.length)
      throw new ApiError(400, "project_folder_required", "Choose a local or remote folder with existing project files first.");
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : basename(folderPath || "Workspace");
    const preset = typeof body.preset === "string" && body.preset.trim() ? body.preset.trim() : "starter";

    const hasRecordLinks = projectFields.some(field => field.type === "backoffice" && field.value?.recordIds.length);
    if ((body.matters !== undefined || hasRecordLinks) && folderPath && (await readProjectDetails(folderPath)).revision > 0)
      throw new ApiError(409, "project_already_initialized", "This folder already has project details. Open its Project Home to change its linked records, or choose a new folder.");

    let newProjectId: string | undefined;
    if (body.folderMode === "default") {
      if (folderPath || !readStringField(body, "name")) throw new ApiError(400, "invalid_payload", "A default-folder project needs a name and no selected path.");
      try {
        const created = await createLocalProjectFolder(config, name);
        newProjectId = created.id;
        folderPath = created.folderPath;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(422, "project_folder_unavailable", "The project folder could not be created. Check folder access or choose your own folder.");
      }
    }
    if (!folderPath) {
      throw new ApiError(400, "invalid_payload", "folderPath is required");
    }

    const { workspace, persisted } = await registerLocalProject(config, {
      folderPath,
      name,
      preset,
      projectFields,
      id: newProjectId,
      registerExisting: body.registerExisting === true,
      appFiles: body.appFiles,
    });
    if (preparedFolders?.length || initializeFromFolders)
      await options.projectFolders?.attach(workspace, preparedFolders ?? [], initializeFromFolders);
    onWorkspacesChanged();

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.create",
      target: workspace.path,
      summary: `${body.registerExisting === true ? "Registered existing" : "Created"} workspace ${name}`,
      timestamp: Date.now(),
    });

    if (ctx.actor?.type === "host" && (body.registerExisting === true || body.folderMode === "selected") && preset === "starter") options.onClientFolderAdded?.(workspace);
    if (newProjectOnly) return jsonResponse({
      activeId: workspace.id,
      project: { id: workspace.id, name: workspace.name, localFolder: workspaceContentPath(workspace), engineFolder: workspace.path, ...await readProjectDetails(workspace.path) },
      persisted,
    }, 201);
    return jsonResponse({
      activeId: workspace.id,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    }, 201);
  };
  addRoute(routes, "POST", "/workspaces/local", "host", (ctx) => createLocalWorkspace(ctx));
  // Agents can create a fresh project using collaborator permissions, without host folder-registration access.
  addRoute(routes, "POST", "/workspaces/projects", "client", (ctx) => createLocalWorkspace(ctx, true));

  addRoute(routes, "PATCH", "/workspaces/:id/display-name", "host", async (ctx) => {
    ensureWritable(config);
    const workspace = await resolveWorkspaceForRegistry(ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const nextDisplayName = typeof body.displayName === "string" && body.displayName.trim()
      ? body.displayName.trim()
      : undefined;

    const persisted = await renameRegisteredWorkspace(config, workspace.id, nextDisplayName);
    onWorkspacesChanged();
    if (nextDisplayName) await onProjectRenamed(workspace.id, nextDisplayName);

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.rename",
      target: workspace.path || workspace.baseUrl || "workspace",
      summary: `Updated workspace display name${nextDisplayName ? ` to ${nextDisplayName}` : ""}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: config.workspaces[0]?.id ?? null,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    });
  });

  addRoute(routes, "POST", "/workspaces/:id/activate", "host", async (ctx) => {
    // LAWOSS: registry changes are serialized (lawoss/workspace-registry-lock.ts).
    return serializeWorkspaceMutation(config, async () => {
      const workspace = await resolveWorkspaceForRegistry(ctx.params.id);
      // Validate the original folder before bootstrap, so a disconnected project
      // is not replaced by an empty one.
      if (workspace.workspaceType === "local") await resolveWorkspace(config, workspace.id);
      const queryPersist = parseOptionalBoolean(ctx.url.searchParams.get("persist"), "persist");
      const body = queryPersist === undefined ? await readOptionalJsonBody(ctx.request) : {};
      const persist = queryPersist ?? (body.persist === true);
      if (persist) ensureWritable(config);
      config.workspaces = [
        workspace,
        ...config.workspaces.filter((entry) => entry.id !== workspace.id),
      ];
      const persisted = persist ? await persistServerWorkspaceState(config, []) : false;
      await recordAudit(workspace.path, {
        id: shortId(),
        workspaceId: workspace.id,
        actor: ctx.actor ?? { type: "host" },
        action: "workspace.activate",
        target: "workspace",
        summary: "Switched active workspace",
        timestamp: Date.now(),
      });
      // Activation is navigation. Disposing this instance would abort delegated
      // or scheduled work already running here. Configuration changes use the
      // separate reload coordinator and explicit engine reload endpoint.
      return jsonResponse({ activeId: workspace.id, workspace: serializeWorkspace(workspace), persisted });
    });
  });

  addRoute(routes, "DELETE", "/workspaces/:id", "host", async (ctx) => {
    ensureWritable(config);

    // Removing a registration does not read or change its folder. It must
    // remain possible when a drive is disconnected or the folder was moved.
    const workspace = registeredWorkspace(ctx.params.id);

    if (workspace.preset === "main-assistant") throw new ApiError(400, "assistant_required", "The main assistant cannot be removed from the project registry.");
    const { deleted, persisted } = await unregisterWorkspace(config, workspace);
    onWorkspacesChanged();
    if (deleted) await onProjectRemoved(workspace.id);

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.delete",
      target: "workspace",
      summary: "Deleted workspace from LegalWork server",
      timestamp: Date.now(),
    });

    const active = config.workspaces[0] ?? null;
    return jsonResponse({
      ok: true,
      deleted,
      persisted,
      activeId: active?.id ?? null,
      items: config.workspaces.map(serializeWorkspace),
      workspaces: config.workspaces.map(serializeWorkspace),
    });
  });
}
