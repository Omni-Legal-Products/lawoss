import { existsSync, watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";

import type { ReloadEventStore } from "./events.js";
import { createConcurrencyLimiter } from "./lawoss/concurrency-limiter.js";
import { computeReloadFingerprint, fingerprintedReloadReasons, type ReloadFileHints } from "./reload-fingerprint.js";
import type { ReloadReason, ReloadTrigger, ServerConfig, WorkspaceInfo } from "./types.js";
import { activeEngineProjects } from "./legalwork-runtime-config.js";

type LogLevel = "info" | "warn" | "error";

type Logger = {
  log: (level: LogLevel, message: string, attributes?: Record<string, unknown>) => void;
};

type DirectoryTreeWatcher = {
  scheduleRescan: () => void;
  close: () => void;
};

type WorkspaceReloadWatcher = {
  root: string;
  refreshBaseline: (reasons?: ReloadReason[]) => Promise<void>;
  close: () => void;
};

const bootstrapReasons: ReloadReason[] = ["agents", "commands", "skills"];
type BootstrapScope = { depth: number; revision: number; refreshers: Set<() => Promise<void>> };
const bootstrapScopes = new WeakMap<ServerConfig, Map<string, BootstrapScope>>();

// 🟡 LAWOSS: na macOS nový fs.watch prebuduje spoločný FSEvents stream procesu a udalosti,
// ktoré ešte nedoručil, môžu pre ostatné sledovania zaniknúť. Nejde len o Bun 1.4.2:
// sonda s dvoma súbormi na Node 24.21.0 stratila 4 z 90 udalostí oproti 0 z 90 bez nového
// sledovania, Node 26.7.0 2 zo 114 oproti 0 z 33 (malá vzorka; Electron nemeraný). Po poslednej
// registrácii z dávky preto jediný časovač raz prejde živé sledovania a tie porovnajú
// odtlačky; nezmenený odtlačok nič nevyšle.
const watcherReconcilers = new Set<() => void>();
let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
function reconcileAfterWatcherRegistration(delayMs: number) {
  if (process.platform !== "darwin") return;
  if (reconcileTimer) clearTimeout(reconcileTimer);
  reconcileTimer = setTimeout(() => {
    reconcileTimer = null;
    for (const reconcile of [...watcherReconcilers]) reconcile();
  }, delayMs);
  reconcileTimer.unref();
}
function removeWatcherReconciler(reconcile: () => void) {
  watcherReconcilers.delete(reconcile);
  if (watcherReconcilers.size || !reconcileTimer) return;
  clearTimeout(reconcileTimer);
  reconcileTimer = null;
}
// 🟡 LAWOSS: odtlačok číta celé súbory (pri plugins celý strom) a server v desktope beží
// v hlavnom procese Electronu. Súbeh je preto spoločný pre všetky pracoviská a inštancie.
// Odpojený NAS nesmie zastaviť sledovanie zmien v ostatných priečinkoch.
const limitFingerprint = createConcurrencyLimiter(2, 30_000);
const watchedReasons: ReloadReason[] = ["config", "agents", "skills", "commands", "plugins"];

function workspaceBootstrapScope(config: ServerConfig, workspace: WorkspaceInfo) {
  let scopes = bootstrapScopes.get(config);
  if (!scopes) { scopes = new Map(); bootstrapScopes.set(config, scopes); }
  const key = JSON.stringify([workspace.id, resolve(workspace.path)]);
  let scope = scopes.get(key);
  if (!scope) { scope = { depth: 0, revision: 0, refreshers: new Set() }; scopes.set(key, scope); }
  const owned = scope;
  return { scope, release: () => { if (!owned.depth && !owned.refreshers.size && scopes.get(key) === owned) scopes.delete(key); } };
}

export function startReloadWatchers(input: {
  config: ServerConfig;
  reloadEvents: ReloadEventStore;
  logger?: Logger | null;
  debounceMs?: number;
  reconcileDelayMs?: number;
  fingerprint?: typeof computeReloadFingerprint;
  /** Poll only after the previous sweep completes. Omit for native notifications. */
  pollIntervalMs?: number;
}) {
  const { config, reloadEvents } = input;
  const logger = input.logger ?? null;
  const debounceMs = typeof input.debounceMs === "number" ? input.debounceMs : 750;
  const reconcileDelayMs = input.reconcileDelayMs ?? debounceMs;
  const fingerprint = input.fingerprint ?? computeReloadFingerprint;
  const pollIntervalMs = input.pollIntervalMs ??
    (process.platform === "darwin" && process.env.LAWOSS_RUST_POLL_RELOAD === "1" ? 3_000 : undefined);

  const workspaceWatchers = new Map<string, WorkspaceReloadWatcher>();
  let stopped = false;

  function syncWorkspaces() {
    if (stopped) return;
    // On demand, only projects in use are watched; a project gets its watcher
    // when it is first used (onEngineProjectActivated).
    const watched = activeEngineProjects(config);
    const roots = new Map(watched.map(workspace => [workspace.id, resolve(workspace.path)]));
    for (const [id, watcher] of workspaceWatchers) {
      if (roots.get(id) === watcher.root) continue;
      watcher.close();
      workspaceWatchers.delete(id);
    }
    for (const workspace of watched) {
      if (workspaceWatchers.has(workspace.id)) continue;
      try {
        const watcher = startWorkspaceReloadWatcher({ workspace, reloadEvents, logger, debounceMs, reconcileDelayMs, fingerprint, pollIntervalMs, bootstrap: workspaceBootstrapScope(config, workspace) });
        workspaceWatchers.set(workspace.id, watcher);
      } catch (error) {
        logger?.log("warn", "Reload watcher failed to start", {
          workspaceId: workspace.id,
          workspacePath: workspace.path,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  syncWorkspaces();

  if (config.workspaces.length) {
    logger?.log("info", `Reload watcher enabled (${config.workspaces.length})`, {
      workspaceCount: config.workspaces.length,
    });
  }

  return {
    syncWorkspaces,
    close: () => {
      stopped = true;
      for (const watcher of workspaceWatchers.values()) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
      }
      workspaceWatchers.clear();
    },
    refreshWorkspace: async (workspaceId: string, reasons?: ReloadReason[]) => {
      await workspaceWatchers.get(workspaceId)?.refreshBaseline(reasons);
    },
    withWorkspaceBootstrap: async <T,>(workspaceId: string, work: () => Promise<T>): Promise<T> => {
      const workspace = config.workspaces.find(item => item.id === workspaceId);
      if (!workspace) return work();
      // Ownership precedes both writes and watcher creation. A project-sync
      // restart or second listener joins this same config/workspace/root scope.
      const { scope, release } = workspaceBootstrapScope(config, workspace);
      scope.depth++; scope.revision++;
      let failed = false;
      try { return await work(); }
      catch (error) { failed = true; throw error; }
      finally {
        try {
          const refreshed = new Set<() => Promise<void>>();
          for (;;) {
            const current = [...scope.refreshers].filter(refresh => !refreshed.has(refresh));
            if (!current.length) break;
            current.forEach(refresh => refreshed.add(refresh));
            const results = await Promise.allSettled(current.map(refresh => refresh()));
            const failure = results.find(result => result.status === "rejected");
            if (failure?.status === "rejected") throw failure.reason;
          }
        } catch (error) { if (!failed) throw error; }
        finally { scope.depth--; scope.revision++; release(); }
      }
    },
  };
}

type ReloadBaseline = { digest: string; hints?: Map<string, string> };

function pollTrigger(root: string, reason: ReloadReason, before?: Map<string, string>, after?: Map<string, string>): ReloadTrigger | undefined {
  if (!before || !after) return;
  const path = [...after.keys()].find(file => before.get(file) !== after.get(file))
    ?? [...before.keys()].find(file => !after.has(file));
  if (!path) return;
  const action = "updated";
  if (reason === "config") return { type: "config", action, path, name: basename(path) };
  if (reason === "plugins") return { type: "plugin", action, path };
  const parts = relative(root, path).split(/[\\/]+/);
  const name = parts[0] === ".opencode" ? parts[2] : parts[1];
  if (reason === "skills") return { type: "skill", action, path, name };
  if (reason === "commands") return { type: "command", action, path, name: name?.replace(/\.md$/i, "") };
  if (reason === "agents") return { type: "agent", action, path, name };
}

function startWorkspaceReloadWatcher(input: {
  workspace: WorkspaceInfo;
  reloadEvents: ReloadEventStore;
  logger: Logger | null;
  debounceMs: number;
  reconcileDelayMs: number;
  pollIntervalMs?: number;
  fingerprint: typeof computeReloadFingerprint;
  bootstrap: ReturnType<typeof workspaceBootstrapScope>;
}): WorkspaceReloadWatcher {
  const { workspace, reloadEvents, logger, debounceMs, reconcileDelayMs, fingerprint, bootstrap } = input;
  const root = resolve(workspace.path);
  const opencodeRoot = join(root, ".opencode");

  const trees: DirectoryTreeWatcher[] = [];
  const baselines = new Map<ReloadReason, ReloadBaseline>();
  const baselineRevisions = new Map<ReloadReason, number>();
  const pendingChecks = new Map<ReloadReason, { timer: ReturnType<typeof setTimeout>; trigger?: ReloadTrigger }>();

  let closed = false;
  let rootWatcher: FSWatcher | null = null;
  let opencodeRootWatcher: FSWatcher | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  const closeAll = () => {
    closed = true;
    clearTimeout(pollTimer);
    baselines.clear();
    for (const pending of pendingChecks.values()) {
      clearTimeout(pending.timer);
    }
    pendingChecks.clear();
    for (const tree of trees) {
      tree.close();
    }
    rootWatcher?.close();
    opencodeRootWatcher?.close();
    bootstrap.scope.refreshers.delete(refreshBootstrapBaseline);
    bootstrap.release();
    removeWatcherReconciler(reconcile);
  };

  // Úloha zatvoreného sledovania čakajúca vo fronte už súbory nečíta.
  const queuedFingerprint = (reason: ReloadReason) => limitFingerprint(async () => {
    if (closed) return null;
    const hints: ReloadFileHints | undefined = input.pollIntervalMs === undefined ? undefined : {};
    const digest = await fingerprint(root, reason, hints);
    return { digest, hints: hints?.files };
  });

  const refreshBaseline = async (reasons: ReloadReason[] = fingerprintedReloadReasons) => {
    for (const reason of reasons) {
      if (closed) return;
      if (!fingerprintedReloadReasons.includes(reason)) continue;
      const revision = (baselineRevisions.get(reason) ?? 0) + 1;
      baselineRevisions.set(reason, revision);
      const current = await queuedFingerprint(reason);
      if (current !== null && !closed && baselineRevisions.get(reason) === revision) baselines.set(reason, current);
    }
  };

  const refreshBootstrapBaseline = () => refreshBaseline(bootstrapReasons);
  bootstrap.scope.refreshers.add(refreshBootstrapBaseline);
  const reconcile = () => { for (const reason of watchedReasons) scheduleReasonCheck(reason); };
  let initialized: Promise<void>;
  // An explicit refresh must wait for the initial scan to avoid stale baselines.
  const watcher: WorkspaceReloadWatcher = {
    root, close: closeAll,
    refreshBaseline: async reasons => { await initialized; await refreshBaseline(reasons); },
  };

  // Best-known named trigger per reason. fs.watch event order and filename
  // presence are platform-dependent (macOS often omits filenames or fires a
  // named check before the write has flushed), so a triggerless path can be
  // the one that finally observes the fingerprint change. Remember the most
  // recent named trigger briefly and attach it to such records instead of
  // emitting trigger-less reload events.
  const NAMED_TRIGGER_TTL_MS = 5_000;
  const lastNamedTrigger = new Map<ReloadReason, { trigger: ReloadTrigger; at: number }>();

  const resolveTrigger = (reason: ReloadReason, trigger?: ReloadTrigger): ReloadTrigger | undefined => {
    if (trigger) return trigger;
    const recent = lastNamedTrigger.get(reason);
    if (recent && Date.now() - recent.at <= NAMED_TRIGGER_TTL_MS) return recent.trigger;
    // Last line of defense: macOS fs.watch can coalesce a config-file write
    // into a single directory-level event (e.g. ".opencode") and never
    // deliver a file-named event at all. If a config/agents fingerprint
    // change is about to be recorded with no trigger, infer it from the
    // files that can produce it — same inference the watch callbacks use.
    if (reason === "config") {
      const candidates = [
        join(root, "opencode.jsonc"),
        join(root, "opencode.json"),
        join(opencodeRoot, "opencode.jsonc"),
        join(opencodeRoot, "opencode.json"),
      ];
      const found = candidates.find((candidate) => existsSync(candidate));
      if (found) return { type: "config", name: basename(found), action: "updated", path: found };
    }
    if (reason === "agents") {
      const agentsPath = join(root, "AGENTS.md");
      if (existsSync(agentsPath)) return { type: "agent", action: "updated", path: agentsPath };
    }
    return undefined;
  };

  const checkReason = async (reason: ReloadReason, trigger?: ReloadTrigger) => {
    await initialized;
    if (closed) return;
    if (!fingerprintedReloadReasons.includes(reason)) return;
    const bundled = bootstrapReasons.includes(reason);
    if (bundled && bootstrap.scope.depth) return;

    const revision = baselineRevisions.get(reason);
    const bootstrapRevision = bootstrap.scope.revision;
    const current = await queuedFingerprint(reason);
    if (current === null || closed || baselineRevisions.get(reason) !== revision || bundled && (bootstrap.scope.depth || bootstrap.scope.revision !== bootstrapRevision)) return;
    const previous = baselines.get(reason);
    baselines.set(reason, current);

    if (!previous || previous.digest === current.digest) return;
    const changed = trigger ?? pollTrigger(root, reason, previous.hints, current.hints);
    reloadEvents.recordDebounced(workspace.id, reason, resolveTrigger(reason, changed), debounceMs);
  };

  // macOS can block the desktop main thread in FSEvents registration or close.
  // Reuse the bounded fingerprint queue in polling mode without opening
  // any native watchers. Schedule the next sweep only once this one settles.
  if (input.pollIntervalMs !== undefined) {
    const report = (error: unknown) => logger?.log("warn", "Reload fingerprint failed", {
      workspaceId: workspace.id, error: error instanceof Error ? error.message : String(error),
    });
    const schedulePoll = () => {
      if (closed) return;
      pollTimer = setTimeout(async () => {
        for (const reason of watchedReasons) {
          if (closed) return;
          await checkReason(reason).catch(report);
        }
        schedulePoll();
      }, input.pollIntervalMs);
      pollTimer.unref();
    };
    initialized = refreshBaseline().catch(report);
    void initialized.then(schedulePoll);
    return watcher;
  }

  const scheduleReasonCheck = (reason: ReloadReason, trigger?: ReloadTrigger) => {
    if (closed) return;
    if (!fingerprintedReloadReasons.includes(reason)) return;
    if (trigger) lastNamedTrigger.set(reason, { trigger, at: Date.now() });

    const existing = pendingChecks.get(reason);
    if (existing) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(() => {
      const pending = pendingChecks.get(reason);
      pendingChecks.delete(reason);
      void checkReason(reason, pending?.trigger ?? trigger);
    }, debounceMs);
    // Coalescing must not lose a named trigger: a triggerless directory-level
    // event arriving inside the debounce window previously overwrote the
    // pending file trigger with undefined (platform-dependent event order —
    // surfaced as a macOS-only CI flake in reload-events.e2e.test.ts).
    pendingChecks.set(reason, { timer, trigger: trigger ?? existing?.trigger });
  };

  const ensureOpencodeRootWatcher = () => {
    if (closed) return;
    if (!existsSync(opencodeRoot)) {
      opencodeRootWatcher?.close();
      opencodeRootWatcher = null;
      return;
    }
    if (opencodeRootWatcher) return;

    try {
      opencodeRootWatcher = watch(
        opencodeRoot,
        { persistent: false },
        (_eventType, filename) => {
          const raw = filename ? filename.toString() : "";
          const name = raw.trim();
          if (!name) {
            const inferredConfigPath = existsSync(join(opencodeRoot, "opencode.jsonc"))
              ? join(opencodeRoot, "opencode.jsonc")
              : existsSync(join(opencodeRoot, "opencode.json"))
                ? join(opencodeRoot, "opencode.json")
                : null;
            scheduleReasonCheck("config", inferredConfigPath
              ? { type: "config", name: basename(inferredConfigPath), action: "updated", path: inferredConfigPath }
              : undefined);
            for (const tree of trees) tree.scheduleRescan();
            return;
          }

          if (name === "opencode.json" || name === "opencode.jsonc") {
            scheduleReasonCheck("config", {
              type: "config",
              name,
              action: "updated",
              path: join(opencodeRoot, name),
            });
            return;
          }

          if (name === "skills" || name === "commands" || name === "plugins" || name === "agents" || name === "agent") {
            for (const tree of trees) tree.scheduleRescan();
          }
        },
      );
      opencodeRootWatcher.on("error", (error) => {
        logger?.log("warn", "Reload watcher .opencode error", {
          workspaceId: workspace.id,
          workspacePath: root,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      reconcileAfterWatcherRegistration(reconcileDelayMs);
    } catch (error) {
      logger?.log("warn", "Reload watcher .opencode failed", {
        workspaceId: workspace.id,
        workspacePath: root,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // Watch the workspace root for top-level config files.
  if (existsSync(root)) {
    try {
      rootWatcher = watch(
        root,
        { persistent: false },
        (_eventType, filename) => {
          const raw = filename ? filename.toString() : "";
          const name = raw.trim();
          if (!name) {
            // macOS fs.watch may omit the filename for directory events.
            // Infer the trigger like ensureOpencodeRootWatcher does so config
            // reload events keep their trigger {name, path} on macOS.
            const inferredConfigPath = existsSync(join(root, "opencode.jsonc"))
              ? join(root, "opencode.jsonc")
              : existsSync(join(root, "opencode.json"))
                ? join(root, "opencode.json")
                : null;
            scheduleReasonCheck("config", inferredConfigPath
              ? { type: "config", name: basename(inferredConfigPath), action: "updated", path: inferredConfigPath }
              : undefined);
            const agentsPath = join(root, "AGENTS.md");
            scheduleReasonCheck("agents", existsSync(agentsPath)
              ? { type: "agent", action: "updated", path: agentsPath }
              : undefined);
            for (const tree of trees) tree.scheduleRescan();
            return;
          }

          if (name === "opencode.json" || name === "opencode.jsonc") {
            scheduleReasonCheck("config", {
              type: "config",
              name,
              action: "updated",
              path: join(root, name),
            });
            return;
          }

          if (name === "AGENTS.md") {
            scheduleReasonCheck("agents", {
              type: "agent",
              action: "updated",
              path: join(root, name),
            });
            return;
          }

          // If .opencode is created/removed, rescan the relevant trees.
          if (name === ".opencode") {
            ensureOpencodeRootWatcher();
            scheduleReasonCheck("config");
            for (const tree of trees) tree.scheduleRescan();
          }
        },
      );
      rootWatcher.on("error", (error) => {
        logger?.log("warn", "Reload watcher root error", {
          workspaceId: workspace.id,
          workspacePath: root,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error) {
      logger?.log("warn", "Reload watcher root failed", {
        workspaceId: workspace.id,
        workspacePath: root,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  ensureOpencodeRootWatcher();

  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "skills"),
      workspace,
      reason: "skills",
      triggerType: "skill",
      logger,
      onWatcherRegistered: () => reconcileAfterWatcherRegistration(reconcileDelayMs),
      onChange: (trigger) => scheduleReasonCheck("skills", trigger),
    }),
  );
  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "commands"),
      workspace,
      reason: "commands",
      triggerType: "command",
      logger,
      onWatcherRegistered: () => reconcileAfterWatcherRegistration(reconcileDelayMs),
      onChange: (trigger) => scheduleReasonCheck("commands", trigger),
    }),
  );
  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "plugins"),
      workspace,
      reason: "plugins",
      triggerType: "plugin",
      logger,
      onWatcherRegistered: () => reconcileAfterWatcherRegistration(reconcileDelayMs),
      onChange: (trigger) => scheduleReasonCheck("plugins", trigger),
    }),
  );
  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "agents"),
      workspace,
      reason: "agents",
      triggerType: "agent",
      logger,
      onWatcherRegistered: () => reconcileAfterWatcherRegistration(reconcileDelayMs),
      onChange: (trigger) => scheduleReasonCheck("agents", trigger),
    }),
  );
  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "agent"),
      workspace,
      reason: "agents",
      triggerType: "agent",
      logger,
      onWatcherRegistered: () => reconcileAfterWatcherRegistration(reconcileDelayMs),
      onChange: (trigger) => scheduleReasonCheck("agents", trigger),
    }),
  );

  // Kick off an initial scan so we start watching existing trees.
  for (const tree of trees) {
    tree.scheduleRescan();
  }
  initialized = refreshBaseline();

  // Triggerless checks keep any pending named trigger; fingerprints gate emission.
  watcherReconcilers.add(reconcile);
  reconcileAfterWatcherRegistration(reconcileDelayMs);

  return watcher;
}

function createDirectoryTreeWatcher(input: {
  rootDir: string;
  workspace: WorkspaceInfo;
  reason: ReloadReason;
  triggerType: ReloadTrigger["type"];
  logger: Logger | null;
  onWatcherRegistered: () => void;
  onChange: (trigger?: ReloadTrigger) => void;
}): DirectoryTreeWatcher {
  const { rootDir, workspace, reason, triggerType, logger, onWatcherRegistered, onChange } = input;
  const resolvedRoot = resolve(rootDir);
  // Windows rejects a parent rename while a descendant directory is open.
  // Its native recursive watch needs only the tree root's handle.
  const nativeRecursive = process.platform === "win32";

  const watchers = new Map<string, FSWatcher>();
  let closed = false;
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  let scanning = false;
  let rescanRequested = false;
  let lastRootExists = existsSync(resolvedRoot);

  const close = () => {
    if (closed) return;
    closed = true;
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    for (const watcher of watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    watchers.clear();
  };

  const record = (path: string) => {
    const trigger: ReloadTrigger = {
      type: triggerType,
      action: "updated",
      path,
    };

    if (reason === "skills" || reason === "commands" || reason === "agents") {
      const rel = path.slice(resolvedRoot.length).replace(/^[/\\]+/, "");
      const name = rel.split(/[/\\]+/).filter(Boolean)[0] ?? "";
      if (name) {
        trigger.name = reason === "commands" ? name.replace(/\.md$/i, "") : name;
      }
    }

    onChange(trigger);
  };

  const shouldIgnoreEntry = (absPath: string) => {
    const base = basename(absPath);
    if (!base) return true;
    if (base === ".DS_Store" || base === "Thumbs.db") return true;
    if (base.startsWith(".") || base.endsWith("~") || base.endsWith(".tmp") || base.endsWith(".swp")) return true;
    return false;
  };

  const shouldRecordEntry = (absPath: string) => {
    if (shouldIgnoreEntry(absPath)) return false;
    const base = basename(absPath);
    if (triggerType === "skill") return /^SKILL\.md$/i.test(base);
    if (triggerType === "command") return /\.md$/i.test(base);
    if (triggerType === "agent") return /\.(md|json|jsonc)$/i.test(base);
    return true;
  };

  const shouldSkipDir = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return true;
    if (trimmed === ".git" || trimmed === "node_modules") return true;
    return false;
  };

  const ensureWatcher = (dir: string) => {
    // 🟡 LAWOSS: scan() môže dobehnúť až po close(); nový watcher by ostal otvorený
    // navždy a na Windows by držal priečinok (EBUSY, „priečinok používa iný program“).
    if (closed || watchers.has(dir) || nativeRecursive && dir !== resolvedRoot) return;
    try {
      const watcher = watch(
        dir,
        { persistent: false, ...(nativeRecursive ? { recursive: true } : {}) },
        (_eventType, filename) => {
          if (closed) return;
          const raw = filename ? filename.toString() : "";
          const name = raw.trim();
          const absPath = name ? join(dir, name) : dir;
          if (nativeRecursive && name && relative(resolvedRoot, absPath).split(/[/\\]+/).some(shouldSkipDir)) return;
          if (shouldRecordEntry(absPath)) {
            record(absPath);
          }
          scheduleRescan();
        },
      );
      watcher.on("error", (error) => {
        logger?.log("warn", "Reload watcher dir error", {
          workspaceId: workspace.id,
          reason,
          dir,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      watchers.set(dir, watcher);
    } catch (error) {
      logger?.log("warn", "Reload watcher dir failed", {
        workspaceId: workspace.id,
        reason,
        dir,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const scanDirs = async (): Promise<Set<string>> => {
    const dirs = new Set<string>();
    const stack = [resolvedRoot];
    while (stack.length) {
      const dir = stack.pop();
      if (!dir) continue;
      dirs.add(dir);
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (shouldSkipDir(entry.name)) continue;
        stack.push(join(dir, entry.name));
      }
    }
    return dirs;
  };

  const scan = async () => {
    if (closed) return;
    if (scanning) {
      rescanRequested = true;
      return;
    }
    scanning = true;
    try {
      const existsNow = existsSync(resolvedRoot);
      if (existsNow !== lastRootExists) {
        lastRootExists = existsNow;
        onChange({ type: triggerType, action: "updated", path: resolvedRoot });
      }
      if (!existsNow) {
        for (const watcher of watchers.values()) {
          try {
            watcher.close();
          } catch {
            // ignore
          }
        }
        watchers.clear();
        return;
      }

      const dirs = nativeRecursive ? new Set([resolvedRoot]) : await scanDirs();
      if (closed) return;
      const registered = watchers.size;
      for (const dir of dirs) {
        ensureWatcher(dir);
      }
      if (watchers.size > registered) onWatcherRegistered();
      for (const dir of Array.from(watchers.keys())) {
        if (!dirs.has(dir)) {
          const watcher = watchers.get(dir);
          try {
            watcher?.close();
          } catch {
            // ignore
          }
          watchers.delete(dir);
        }
      }
    } finally {
      scanning = false;
      if (rescanRequested) {
        rescanRequested = false;
        scheduleRescan();
      }
    }
  };

  const scheduleRescan = () => {
    if (closed) return;
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      void scan();
    }, 200);
  };

  return { scheduleRescan, close };
}
