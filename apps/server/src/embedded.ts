import { acquireRuntimeDbLifetime } from "./runtime-db-lifecycle.js";
import { completeProjectMigrationProgress, localProjectReferenceRoots, localProjectsDirectory, prepareLocalProjects } from "./project-storage.js";
import { updateMigrationProgress } from "./migration-progress.js";
import { projectSessionMovesPending } from "./project-storage-sessions.js";
import { persistServerWorkspaceState } from "./routes/workspaces.js";
import { stopManagedOpencodeService } from "./managed-opencode-service.js";
// 🟡 LAWOSS: upstream lokálne úložisko projektov je vypnuté (lawoss/project-storage-policy.ts).
import { LAWOSS_LOCAL_PROJECT_STORAGE } from "./lawoss/project-storage-policy.js";
/**
 * Single entry point for embedding the LegalWork server in-process.
 *
 * Handles config resolution, managed OpenCode spawn, and server start
 * in one call -- mirrors what cli.ts does but returns a handle instead
 * of owning the process lifecycle.
 */
import { mkdir } from "node:fs/promises";
import { connectorRuntimeCapability } from "./connectors/capability.js";
import { prepareConnectorStorage } from "./connectors/store.js";
import { bootstrapRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import { join, resolve } from "node:path";
import { engineStorageDir } from "./engine-storage.js";
import { resolveServerConfig, type CliArgs } from "./config.js";
import { resolveEngineExecutable, type ManagedOpencodeServer, type OpencodeExecutionSnapshot } from "./managed-opencode.js";
import { startServer } from "./server.js";
import { ensureWorkspaceFiles, ensureWorkspaceFilesForBootstrap } from "./workspace-init.js";
import { workspaceAppFilesRoot, usesExternalWorkspaceAppFiles } from "./lawoss/workspace-app-files.js";
import { keepProjectStateDownloaded } from "./project-availability.js";
import { globalSkillsDir } from "./workspace-files.js";
// 🟡 LAWOSS: anglické pribalené workflowy sa neinštalujú (MČ 10. 11. 2026, #255 A2).
import { ensureLawossBundledWorkflows } from "./lawoss/hidden-bundled-workflows.js";
import { retireSharedLegacyReview } from "./reviews/retire-legacy.js";
import {
  keepLegalworkRuntimeConfigFileFresh,
  legalworkRuntimeConfigFilePath,
  writeLegalworkRuntimeConfigFile,
  systemOneCorpusSearchEnabled,
  legalworkMandatoryRuntimeConfigContent,
} from "./legalwork-runtime-config.js";
import { globalOpenCodeConfigPath } from "./mcp.js";
import { importConnectorsAtStart } from "./mcp-shared-store.js";
import { repairAllWorkspaceRuntimeProviders } from "./runtime-provider-repair.js";
import { prepareManagedOpencodeDependencies } from "./managed-opencode-dependencies.js";
import { prepareManagedOpencodeEngineDb } from "./managed-opencode-db.js";
import { refreshEigenweltPaidManifest } from "./eigenwelt-paid-manifest.js";
import { ensureFreshPlatformToken, reconnectWaitingProfiles } from "./eigenwelt-refresh.js";
import type { ServeResult } from "./serve-node.js";
import type { ServerConfig, WordAddinConfig } from "./types.js";
import { orgPolicyEngineDir } from "./org-policy-engine.js";
import { createConfiguredManagedEngine, startManagedEngineLifecycle } from "./managed-engine-lifecycle.js";
import { readSystemOneSettings } from "./systemone.js";
import pkg from "../package.json" with { type: "json" };
import { legacyMcpAuthPath } from "./legacy-mcp-credentials.js";
import { prepareIsolatedEngineHome } from "./lawoss/engine-home.js";
import { opencodeEngineIdentity } from "@legalwork/opencode-release/candidate";
import { WikiStore } from "./wiki/store.js";
import { canonicalProjectPath, projectPathKey } from "./workspace-path-match.js";
import { issueWikiAgentTicket } from "./wiki/agent-access.js";
import { createEngineTicketSettler } from "./lawoss/engine-agent-ticket.js";
import { WIKI_AGENT_TICKET_ENV } from "./lawoss/engine-agent-contract.js";
// 🟡 LAWOSS: na Windows relative() medzi diskami vráti absolútnu cestu bez "..".
import { isPathWithin } from "./lawoss/path-within.js";
import { restoreClientsFromHost } from "./lawoss/server-config-recovery.js"; // 🟡 LAWOSS #553

export type HostWorkspaceAppFilesPolicy = {
  path: string;
  appFiles: "outside";
};

export type EmbeddedServerOptions = CliArgs & {
  getUiLocale?: ServerConfig["getUiLocale"];
  /** Publish the bound API while the managed engine is still starting/migrating. */
  onListening?: (connection: { port: number; url: string }) => void;
  /** Desktop networking stack, including its system proxy, for model assets. */
  modelDownloadFetch?: import("./ocr/models.js").ModelDownloadFetch;
  /** Host-resolved existing Node/OpenSSL runtime for policy-controlled HTTP hops. Never read from configuration or HTTP. */
  rawHttpNodeExecutable?: () => string;
  /** Existing physical Node/image modules for isolated, cancellable image crops. Host-only. */
  toolImageRasterRuntime?: import("./types.js").ServerRuntimeOptions["toolImageRasterRuntime"];
  /** Host-resolved bundled SDK location, including the desktop development build. */
  opencodeSdkDirectory?: string;
  decryptLegacyConnectorSecrets?: ServerConfig["decryptLegacyConnectorSecrets"];
  /** Fallback only; explicit CLI, environment and file approval settings take precedence. */
  defaultApprovalMode?: ServerConfig["approval"]["mode"];
  /** Host-owned approval presentation for manual mode. */
  requestHostApproval?: ServerConfig["requestHostApproval"];
  desktopSupport?: ServerConfig["desktopSupport"];
  /** When true, spawn a managed OpenCode child process. */
  manageOpencode?: boolean;
  /** Host-only existing execution boundary; desktop defaults to protected. */
  managedEngineSandbox?: boolean;
  /** Path to the OpenCode binary. Falls back to LEGALWORK_OPENCODE_BIN env. */
  opencodeBin?: string;
  /** Host-only artifact capability, unavailable to HTTP or configuration files. */
  opencodeCandidateBuild?: import("@legalwork/opencode-release/candidate").VerifiedOpencodeCandidate;
  /** Working directory for the managed OpenCode process. */
  opencodeCwd?: string;
  /** OS-resolved Documents project root provided by the desktop host (LAWOSS: default for new client folders). */
  projectsDirectory?: string;
  /** Native folder-picker hook, forwarded to ServerConfig.pickDirectory. */
  pickDirectory?: ServerConfig["pickDirectory"];
  renderHtmlPdf?: ServerConfig["renderHtmlPdf"];
  /** LAWOSS: OS Trash hook, forwarded to ServerConfig.trashItem (lawoss/file-operations.ts). */
  trashItem?: ServerConfig["trashItem"];
  /** Desktop recorder hook, forwarded to Office add-in API routes. */
  recorder?: ServerConfig["recorder"];
  /** Outside-mode policy supplied by the embedding host before workspace initialization. */
  hostWorkspaces?: readonly import("./types.js").WorkspaceConfig[];
  reconnectHostWorkspace?: ServerConfig["reconnectHostWorkspace"];
  hostWorkspaceAppFiles?: readonly HostWorkspaceAppFilesPolicy[];
};

function applyHostWorkspaceAppFilesPolicy(
  config: ServerConfig,
  policies: readonly HostWorkspaceAppFilesPolicy[] | undefined,
): void {
  const outsideRoots = (policies ?? [])
    .filter((policy) => policy.appFiles === "outside" && policy.path.trim())
    .map((policy) => resolve(policy.path));
  if (outsideRoots.length === 0) return;
  for (const workspace of config.workspaces) {
    const workspacePath = resolve(workspace.path);
    if (outsideRoots.some((root) => isPathWithin(root, workspacePath))) {
      workspace.appFiles = "outside";
    }
  }
}

export type EmbeddedServerHandle = {
  /** Bound port the HTTP server is listening on. */
  port: number;
  /** Bound port of the Office add-in HTTPS listener, or null when it is off. */
  wordAddinPort: number | null;
  /** Start, move or stop the Office add-in listener without restarting server and engine; resolves to its bound port. */
  setWordAddin: (wordAddin: WordAddinConfig) => Promise<number | null>;
  /** Full base URL, e.g. http://127.0.0.1:48123 */
  url: string;
  /** The resolved server config (with OpenCode URLs populated). */
  config: ServerConfig;
  /** Host-only selection captured before project roots change during migration. */
  selectedWorkspaceId: string | null;
  /** Redacted details for the managed OpenCode child process, when spawned. */
  managedOpencodeExecution: OpencodeExecutionSnapshot | null;
  /** Completion of the current managed engine ticket probe, including its server-side cleanup. */
  readonly managedEngineTicketSettled: Promise<void>;
  managedOpencodeStatus: () => { running: boolean; pid: number | null } | null;
  /** Stop the HTTP server and managed OpenCode (if any). */
  stop: () => Promise<void>;
  /** Host-only notification after a successful explicit OS trust change. */
  invalidateRawHttpTrust: () => void;
  /** Host-only: the operating system reports a network connection again (or the computer woke up). */
  networkMayBeBack: () => void;
};

async function selectedEmbeddedWorkspaceId(config: ServerConfig, directory: string | undefined): Promise<string | null> {
  if (!directory?.trim()) return null;
  const roots = config.workspaces.flatMap(workspace => [workspace.path, workspace.contentPath, workspace.previousPath]
    .flatMap(path => path ? [{ id: workspace.id, path }] : []));
  const key = projectPathKey(directory);
  const exact = () => [...new Set(roots.filter(root => projectPathKey(root.path) === key).map(root => root.id))];
  let ids = exact();
  if (ids.length) return ids.length === 1 ? ids[0] : null;
  // Receipts are local. An old mapped-drive selection must not require its
  // document drive merely to identify an already-relocated engine home.
  for (const workspace of config.workspaces.filter(workspace => workspace.previousPath)) {
    try {
      const local = await localProjectReferenceRoots(workspace);
      roots.push(...(local.previousPaths ?? []).map(path => ({ id: workspace.id, path })));
    } catch { /* An unrelated damaged receipt must not block other projects. */ }
  }
  ids = exact();
  if (ids.length) return ids.length === 1 ? ids[0] : null;
  // One startup-boundary canonical lookup handles pre-migration Windows and
  // symlink aliases. Connection snapshots never repeat filesystem matching.
  const canonical = projectPathKey(await canonicalProjectPath(directory));
  const resolved = await Promise.all(roots.map(async root => ({ id: root.id, key: projectPathKey(await canonicalProjectPath(root.path)) })));
  ids = [...new Set(resolved.filter(root => root.key === canonical).map(root => root.id))];
  return ids.length === 1 ? ids[0] : null;
}

export async function startEmbeddedServer(options: EmbeddedServerOptions): Promise<EmbeddedServerHandle> {
  const config = await resolveServerConfig(options, { approvalMode: options.defaultApprovalMode });
  if (options.workspaces.length && options.hostWorkspaces) {
    const { buildWorkspaceInfos } = await import("./workspaces.js");
    const hostEntries = buildWorkspaceInfos([...options.hostWorkspaces], process.cwd());
    config.workspaces = config.workspaces.map(entry => hostEntries.find(host => host.path === entry.path) ?? entry);
  }
  await restoreClientsFromHost(config, options.hostWorkspaces); // 🟡 LAWOSS #553 #581: klienti zo zoznamu appky po neobnoviteľnom server.json, mená z kariet
  config.reconnectHostWorkspace = options.reconnectHostWorkspace;
  applyHostWorkspaceAppFilesPolicy(config, options.hostWorkspaceAppFiles);
  config.decryptLegacyConnectorSecrets = options.decryptLegacyConnectorSecrets;
  const managedEngine = options.manageOpencode === true && !config.opencodeBaseUrl;
  if (managedEngine) await opencodeEngineIdentity(options.opencodeBin?.trim() || "opencode", options.opencodeCandidateBuild);
  config.agentSandboxEnabled = managedEngine && options.managedEngineSandbox !== false;
  config.engineProjectTrustRequired = managedEngine;
  config.engineConfigurationMode = "native-project";
  // 🟡 LAWOSS: upstream on-demand project publication is not adopted; every publication is a full rebuild
  // (legalwork-runtime-config.ts, docs/upstream-sync-v0.3.26.md).
  config.engineProjectsOnDemand = false;
  config.requestHostApproval = options.requestHostApproval;
  config.desktopSupport = options.desktopSupport;
  config.getUiLocale = options.getUiLocale;
  config.pickDirectory = options.pickDirectory ?? null;
  config.trashItem = options.trashItem ?? null;
  config.renderHtmlPdf = options.renderHtmlPdf;
  // 🟡 LAWOSS: Documents root is only the default for new client folders, not an app-owned project home.
  config.lawossProjectsRoot = options.projectsDirectory;
  if (managedEngine && LAWOSS_LOCAL_PROJECT_STORAGE) config.projectsDirectory = options.projectsDirectory || localProjectsDirectory();
  config.recorder = options.recorder ?? null;
  // Ask the storage client to keep established project homes downloaded.
  const projectStatePinned = config.readOnly ? Promise.resolve() : Promise.all(config.workspaces.filter(workspace => !managedEngine || workspace.contentPath).map(workspace => keepProjectStateDownloaded(workspace.path)));
  projectStatePinned.catch(() => undefined);

  // Spawn managed OpenCode if requested and no explicit base URL was provided.
  const managed: {
    engine: ManagedOpencodeServer | null;
    lifecycle: Awaited<ReturnType<typeof startManagedEngineLifecycle>> | null;
  } = { engine: null, lifecycle: null };
  const lifetime = acquireRuntimeDbLifetime(config);
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let unsubscribe: (() => Promise<void>) | undefined;
  let refresh: Promise<unknown> = Promise.resolve();
  // LAWOSS: the client the managed engine is started for; its location settles the agent ticket.
  let managedWorkspacePath: string | undefined;
  const ticketStop = new AbortController();
  // 🟡 LAWOSS #476: every engine the lifecycle publishes (also after a crash) gets its ticket window settled.
  const tickets = createEngineTicketSettler(config, () => managedWorkspacePath ?? config.workspaces[0]?.path ?? "", ticketStop.signal,
    (error) => console.warn(`[embedded] engine ticket window left open: ${error instanceof Error ? error.message : String(error)}`));
  let stopped = false;
  let stopPromise: Promise<void> | undefined;
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopped = true;
    stopPromise = (async () => {
      const errors: unknown[] = [];
      // Unsubscribe synchronously; accepted writes and jobs still drain before the owner releases.
      const freshness = unsubscribe?.();
      ticketStop.abort();
      // 🟡 LAWOSS #561: event streams end before the engine they relay stops.
      for (const operation of [() => freshness, () => tickets.settled, () => refresh, () => server?.releaseEngineEvents(),
        () => managed.lifecycle ? managed.lifecycle.close() : managed.engine?.close(), () => server?.stop(), () => lifetime.release()]) {
        try { await operation(); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, "Failed to stop embedded server resources");
    })();
    return stopPromise;
  };
  try { return await lifetime.run(async () => {

  // Desktop startup owns this one-time transition, before provider repair or
  // connector imports can observe the current configuration.
  const startupWikis = new WikiStore(config);
  try { await startupWikis.list({ publish: false }); } finally { await startupWikis.close(); }
  const selectedWorkspaceId = await selectedEmbeddedWorkspaceId(config, options.opencodeDirectory);
  await bootstrapRuntimeOpencodeConfig(config);
  await prepareConnectorStorage(config);
  const storageMigrationPending = LAWOSS_LOCAL_PROJECT_STORAGE && managedEngine && !config.readOnly && config.workspaces.some(workspace => !workspace.contentPath);
  config.projectStorageMigrating = storageMigrationPending;
  if (storageMigrationPending || LAWOSS_LOCAL_PROJECT_STORAGE && managedEngine && await projectSessionMovesPending(config)) {
    updateMigrationProgress(config, { status: "running", phase: "history", deferredProjects: 0 });
  }
  if (storageMigrationPending) {
    // Stop the predecessor before the original OpenCode history upgrade.
    await stopManagedOpencodeService({ configDirectory: orgPolicyEngineDir(config), stateDirectory: join(engineStorageDir(config), "engine-home", "state") });
  }

  if (!config.readOnly) {
    await retireSharedLegacyReview(globalSkillsDir());
    await ensureLawossBundledWorkflows();
    for (const workspace of config.workspaces) {
      // A disconnected cloud project must not prevent the shared server from
      // starting. Its requests retry initialization and return the real error.
      try {
        if (usesExternalWorkspaceAppFiles(workspace)) {
          // LAWOSS: app files outside the client folder (lawoss/workspace-app-files.ts).
          const appFilesRoot = workspaceAppFilesRoot(config, workspace);
          await mkdir(appFilesRoot, { recursive: true });
          await ensureWorkspaceFiles(appFilesRoot, workspace.preset, {
            skipCloudPin: true,
            root: workspace.path,
            name: workspace.displayName ?? workspace.name,
          });
        } else {
          await ensureWorkspaceFilesForBootstrap(workspace, { skipCloudPin: true });
        }
      } catch (error: unknown) {
        console.warn(`[workspace-init] ${workspace.path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  // Validate saved providers before building engine configuration. Only retired
  // app-owned definitions are removed; invalid user connections remain intact.
  await repairAllWorkspaceRuntimeProviders(config);
  // Desktop connectors are shared by every workspace. Fold what earlier builds
  // stored per workspace or in files into the shared row before the engine
  // config file is built from it, so nothing already connected disappears.
  const connectorImport = await importConnectorsAtStart(config, {
    runtimeConfigFile: legalworkRuntimeConfigFilePath(config),
    globalOpencodeConfigFile: globalOpenCodeConfigPath(),
  }).catch((error: unknown) => {
    console.warn(`[embedded] connector import skipped: ${error instanceof Error ? error.message : String(error)}`);
    return { imported: [] as string[] };
  });
  if (connectorImport.imported.length > 0) {
    console.log(`[embedded] moved connectors into the shared store: ${connectorImport.imported.join(", ")}`);
  }

  // The first model list waits for this instead of failing while the engine starts.
  let engineStarted = () => {}, engineFailed = () => {};
  if (!config.opencodeBaseUrl && options.manageOpencode) {
    config.managedEngineStartup = new Promise<void>((resolve, reject) => { engineStarted = resolve; engineFailed = () => reject(new Error("engine_start_failed")); });
    config.managedEngineStartup.catch(() => {});
  }
  server = await startServer(config, { modelDownloadFetch: options.modelDownloadFetch, publicEngineBinary: () => managed.engine?.execution.command,
    ...(options.rawHttpNodeExecutable ? { rawHttpNodeExecutable: options.rawHttpNodeExecutable } : {}),
    ...(options.toolImageRasterRuntime ? { toolImageRasterRuntime: options.toolImageRasterRuntime } : {}), onListening: async (port) => {
    const serverUrl = `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${port}`;
    options.onListening?.({ port, url: serverUrl });
    await projectStatePinned;
    if (!config.opencodeBaseUrl && options.manageOpencode) {
      // LAWOSS: the workspace requested by the embedding host is the one opened
      // first (its location answers the agent ticket probe). The engine's config
      // root stays the neutral firm-policy folder for every client; an outside
      // client's settings reach only its own locations (lawoss-outside-config.ts).
      const requestedDirectory = options.opencodeDirectory?.trim();
      const workspace = requestedDirectory
        ? config.workspaces.find((entry) => resolve(entry.path) === resolve(requestedDirectory)) ?? config.workspaces[0]
        : config.workspaces[0];
      if (workspace?.path) {
        managedWorkspacePath = workspace.path;
        // Server-managed config file: the engine re-reads it from disk on every
        // instance rebuild, and keepLegalworkRuntimeConfigFileFresh rewrites it
        // on every runtime-DB write — so disposes always pick up current state.
        // SystemOne's settings come from the platform (up to a few seconds):
        // start the engine without them and republish once they allow its tool.
        const runtimeConfigPath = await writeLegalworkRuntimeConfigFile(config, workspace.id, undefined, { deferSystemOne: true });
        void readSystemOneSettings(config)
          .then(settings => systemOneCorpusSearchEnabled(settings) && !stopped ? writeLegalworkRuntimeConfigFile(config, workspace.id) : undefined)
          .catch(() => undefined);
        unsubscribe = keepLegalworkRuntimeConfigFileFresh(config, workspace.id);
        // Fire-and-forget: refresh the GLOBAL paid manifest's model list around
        // the kept key (no-op when not signed in) with the firm's access token,
        // so the list reflects the admin's on/off choices, then rewrite the
        // engine config so the current models appear across every workspace.
        refresh = ensureFreshPlatformToken(config)
          .catch(() => null)
          .then((platformToken) => refreshEigenweltPaidManifest(config, { platformToken }))
          .then((r) => (r.changed && !stopped ? writeLegalworkRuntimeConfigFile(config, workspace.id) : undefined))
          .catch(() => undefined);
        const cwd = options.opencodeCwd
          || process.env.LEGALWORK_MANAGED_OPENCODE_CWD?.trim()
          || workspace.path;
        await mkdir(cwd, { recursive: true });

        // Private engine DB: never share OpenCode's global opencode.db with a
        // separately installed OpenCode — a newer install migrates it to a
        // schema the pinned sidecar can't open, which kills provider listing,
        // MCP connect, and session create (issue #62). Also exported to
        // process.env so server-side direct DB access (opencode-db.ts) targets
        // the same file the engine writes.
        const managedDb = await prepareManagedOpencodeEngineDb(config);
        if (managedDb) process.env.OPENCODE_DB = managedDb.path;

        // LAWOSS: bez relé katalógu modelov a bez OPENCODE_MODELS_URL. Engine číta
        // pribalený katalóg a nič nesťahuje (lawossEngineEnv v managed-opencode.ts).
        const engineHome = join(engineStorageDir(config), "engine-home");
        await mkdir(engineHome, { recursive: true });
        // 🟡 LAWOSS: dáta a cache enginu pod engine-home, raz prenesené prihlásenia (lawoss/engine-home.ts).
        const isolatedEngineEnv = await prepareIsolatedEngineHome(engineHome);
        const database = managedDb?.path || (process.env.OPENCODE_DB ? resolve(cwd, process.env.OPENCODE_DB) : "");
        if (!database) throw new Error("A private managed engine database is required for native restart recovery.");
        process.env.OPENCODE_DB = database;
        const executablePath = await resolveEngineExecutable(options.opencodeBin?.trim() || process.env.LEGALWORK_OPENCODE_BIN?.trim() || "opencode", options.opencodeCwd || process.env.LEGALWORK_MANAGED_OPENCODE_CWD?.trim() || engineHome, process.env);
        await opencodeEngineIdentity(executablePath, options.opencodeCandidateBuild);
        const service = { configDirectory: orgPolicyEngineDir(config), stateDirectory: join(engineHome, "state") };
        const dependencies = await prepareManagedOpencodeDependencies(config, options.opencodeSdkDirectory);
        if (dependencies.reason === "bundle-unavailable") console.warn("[legalwork-server] Prepare desktop resources to validate the released engine's bundled runtime declaration.");
        managed.lifecycle = await startManagedEngineLifecycle({ config, database, service, legacyMcpAuthPath: legacyMcpAuthPath(), onEnginePublished: engine => tickets.settle(engine),
          ...(storageMigrationPending ? { migrateProjectFolders: async () => {
            await unsubscribe?.(); unsubscribe = undefined;
            if (await prepareLocalProjects(config)) await persistServerWorkspaceState(config);
            await writeLegalworkRuntimeConfigFile(config, workspace.id);
            unsubscribe = keepLegalworkRuntimeConfigFileFresh(config, workspace.id);
          } } : {}), create: async (mode, beforeSpawn) => {
          const engine = await createConfiguredManagedEngine(config, {
          bin: executablePath,
          candidateBuild: options.opencodeCandidateBuild,
          binaryRecord: { path: join(engineStorageDir(config), "engine-binary-check.json"), appVersion: pkg.version },
          cwd: options.opencodeCwd || process.env.LEGALWORK_MANAGED_OPENCODE_CWD?.trim() || engineHome,
          beforeSpawn,
          ...(mode === "service" ? { service } : { parentLease: true }),
          excludedPorts: [config.port],
          env: {
            ...(process.env.LEGALWORK_DEV_MODE ? { LEGALWORK_DEV_MODE: process.env.LEGALWORK_DEV_MODE } : {}),
            ...(process.env.LEGALWORK_UI_CONTROL_DISCOVERY ? { LEGALWORK_UI_CONTROL_DISCOVERY: process.env.LEGALWORK_UI_CONTROL_DISCOVERY } : {}),
            LEGALWORK_SERVER_URL: serverUrl,
            // LAWOSS: no server-wide token and no agent secret, only its single-use ticket.
            // Plugins name their chat; the server limits each call to its own workspace (wiki/agent-access.ts).
            [WIKI_AGENT_TICKET_ENV]: issueWikiAgentTicket(config),
            LEGALWORK_CONNECTOR_TOKEN: connectorRuntimeCapability(config),
            OPENCODE_CONFIG: runtimeConfigPath,
            // App-owned discovery root; native guard hooks enforce firm policy.
            OPENCODE_CONFIG_DIR: orgPolicyEngineDir(config),
            OPENCODE_CONFIG_PROJECT_DISABLE: "",
            OPENCODE_TEST_HOME: engineHome,
            XDG_CONFIG_HOME: join(engineHome, "config"),
            XDG_STATE_HOME: service.stateDirectory,
            ...isolatedEngineEnv,
            OPENCODE_CONFIG_CONTENT: await legalworkMandatoryRuntimeConfigContent(config),
            OPENCODE_DB: database,
          },
          });
          managed.engine = engine;
          return engine;
        } });

      }
    }
    engineStarted();
    await completeProjectMigrationProgress(config);
  } }).catch((error: unknown) => {
    engineFailed();
    if (config.migrationProgress) updateMigrationProgress(config, { status: "error" });
    throw error;
  });

  // LAWOSS: not awaited, a cold plugin load must not delay startup; no instance serves anything before it.
  // The probe builds the opened client's location (plugins and MCP); admit it into the MCP budget (RAM 2 GB).
  if (managed.engine) tickets.settle(managed.engine);

  const started = server;
  if (!started) throw new Error("Embedded server did not start");
  return {
    port: started.port,
    wordAddinPort: started.wordAddinPort,
    setWordAddin: (wordAddin) => started.setWordAddin(wordAddin),
    url: `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${started.port}`,
    config,
    selectedWorkspaceId,
    invalidateRawHttpTrust: () => started.invalidateRawHttpTrust(),
    networkMayBeBack: () => reconnectWaitingProfiles("network"),
    get managedOpencodeExecution() { return managed.engine?.execution ?? null; },
    get managedEngineTicketSettled() { return tickets.settled; },
    managedOpencodeStatus: () => managed.engine
      ? { running: managed.engine.running(), pid: managed.engine.pid }
      : null,
    stop,
  };
  }); } catch (error) {
    try { await stop(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], "Embedded server startup and cleanup failed"); }
    throw error;
  }
}
