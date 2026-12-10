import { retireLegacyReview } from "./reviews/retire-legacy.js";
import { basename, dirname, join } from "node:path";
import { readFile, stat, writeFile } from "node:fs/promises";

import { ensureDir, exists } from "./utils.js";
import { ApiError } from "./errors.js";
import { CORE_BUNDLE_SHA1, CORE_OPENCODE_PATHS } from "./core-skills-index.js";
import { coreSkillContent } from "./core-skills-lazy.js";
import { legalworkConfigPath, opencodeConfigPath } from "./workspace-files.js";
import { readJsoncFile } from "./jsonc.js";
import { ensureOpencodeStateDir } from "./opencode-state-dir.js";
import { usesExternalWorkspaceAppFiles, type WorkspaceAppFilesTarget } from "./lawoss/workspace-app-files.js";
import type { ReloadReason } from "./types.js";
import { keepProjectStateDownloaded } from "./project-availability.js";

// One hash over all bundled-core file contents (CORE_BUNDLE_SHA1). Bumps whenever the app ships a new
// version of these files, which triggers a refresh of the private shared library.

type WorkspaceLegalworkConfig = {
  version: number;
  workspace?: {
    name?: string | null;
    createdAt?: number | null;
    preset?: string | null;
  } | null;
  authorizedRoots: string[];
  reload?: {
    auto?: boolean;
    resume?: boolean;
  } | null;
};

type EnsureWorkspaceFilesResult = {
  changed: boolean;
  reloadReasons: ReloadReason[];
};

export type WorkspaceFileBootstrapTarget = WorkspaceAppFilesTarget & {
  path: string;
  preset?: string | null;
};

const NO_WORKSPACE_FILE_CHANGES: EnsureWorkspaceFilesResult = {
  changed: false,
  reloadReasons: [],
};

function normalizePreset(preset: string | null | undefined): string {
  const trimmed = preset?.trim() ?? "";
  if (!trimmed) return "starter";
  return trimmed;
}

async function ensureWorkspaceLegalworkConfig(
  workspaceRoot: string,
  preset: string,
  workspaceMetadata: { root: string; name?: string | null } = { root: workspaceRoot },
): Promise<boolean> {
  const path = legalworkConfigPath(workspaceRoot);
  if (await exists(path)) return false;
  const now = Date.now();
  const config: WorkspaceLegalworkConfig = {
    version: 1,
    workspace: {
      name: workspaceMetadata.name?.trim() || basename(workspaceMetadata.root) || "Workspace",
      createdAt: now,
      preset,
    },
    authorizedRoots: [workspaceMetadata.root],
    reload: null,
  };
  await ensureDir(join(workspaceRoot, ".opencode"));
  await writeFile(path, JSON.stringify(config, null, 2) + "\n", "utf8");
  return true;
}

/**
 * Seed the bundled document tools and internal inference agents into the private library. These are
 * APP-MANAGED: a hash stamp (`.opencode/.legalwork-core`) records the bundle version,
 * and when the app ships a new bundle the stale copies are refreshed in place. Between
 * versions it is a no-op (and a core file the user deletes simply comes back). Files for
 * OTHER skills are never touched. Returns the reload reasons for any files written.
 */
export async function ensureCoreOpencodeFiles(workspaceRoot: string): Promise<ReloadReason[]> {
  const reasons = new Set<ReloadReason>(await retireLegacyReview(workspaceRoot));
  const stampPath = join(workspaceRoot, ".opencode", ".legalwork-core");
  const prev = (await exists(stampPath)) ? (await readFile(stampPath, "utf8")).trim() : "";
  // Refresh when the bundle changed (or this library was never stamped). This overwrites
  // older bundled copies so design/format updates actually reach existing workspaces.
  const refresh = prev !== CORE_BUNDLE_SHA1;
  for (const path of CORE_OPENCODE_PATHS) {
    const dest = join(workspaceRoot, path);
    const present = await exists(dest);
    if (present && !refresh) continue;
    // Contents load only when a file is missing or the bundle changed.
    const content = await coreSkillContent(path);
    if (present && (await readFile(dest, "utf8")) === content) continue; // already identical
    await ensureDir(dirname(dest));
    await writeFile(dest, content, "utf8");
    if (path.includes("/skills/")) reasons.add("skills");
    if (path.includes("/commands/")) reasons.add("commands");
    if (path.includes("/agents/")) reasons.add("agents");
  }
  if (refresh) {
    await ensureDir(join(workspaceRoot, ".opencode"));
    await writeFile(stampPath, `${CORE_BUNDLE_SHA1}\n`, "utf8");
  }
  return Array.from(reasons);
}

async function ensureOpencodeConfig(workspaceRoot: string): Promise<boolean> {
  const path = opencodeConfigPath(workspaceRoot);
  if (await exists(path)) {
    await readJsoncFile<Record<string, unknown>>(path, {}, { allowInvalid: true });
  }
  return false;
}

export async function ensureWorkspaceFiles(
  workspaceRoot: string,
  presetInput: string,
  // LAWOSS: `root`/`name` describe the client folder when app files live outside it.
  options: { skipCloudPin?: boolean; managedHome?: boolean; root?: string; name?: string | null } = {},
): Promise<EnsureWorkspaceFilesResult> {
  const workspaceMetadata = { root: options.root ?? workspaceRoot, name: options.name };
  const preset = normalizePreset(presetInput);
  if (!workspaceRoot.trim()) {
    throw new ApiError(400, "invalid_workspace_path", "workspace path is required");
  }
  // Creation explicitly creates the root before calling us. At startup an
  // existing registered folder may be disconnected: keep its registration,
  // but never recreate it and make missing documents look like an empty project.
  if (!(await stat(workspaceRoot).catch(() => null))?.isDirectory()) {
    return { changed: false, reloadReasons: [] };
  }
  // Before anything writes into .opencode: a stray file of that name makes the
  // engine's instance bootstrap throw EEXIST, which 500s every route for this
  // workspace (issue #62).
  const stateDir = await ensureOpencodeStateDir(workspaceRoot);
  if (!options.skipCloudPin) await keepProjectStateDownloaded(workspaceRoot, { managedHome: options.managedHome });
  if (stateDir.movedTo) {
    console.warn(
      `[workspace-init] ${stateDir.path} was a file, not a folder; moved it to ${stateDir.movedTo} so OpenCode can start.`,
    );
  }
  const reloadReasons = new Set<ReloadReason>();
  if (await ensureOpencodeConfig(workspaceRoot)) reloadReasons.add("config");
  const legalworkConfigChanged = await ensureWorkspaceLegalworkConfig(workspaceRoot, preset, workspaceMetadata);
  for (const reason of await retireLegacyReview(workspaceRoot)) reloadReasons.add(reason);
  // Bundled capabilities belong only to prepareManagedCoreLibrary. Project
  // initialization must never seed or overwrite an authored/legacy package.
  return {
    changed: legalworkConfigChanged || reloadReasons.size > 0,
    reloadReasons: Array.from(reloadReasons),
  };
}

/**
 * Initialize app-managed project files only when the workspace keeps them
 * inside its directory. `outside` is intentionally a no-op: runtime setup is
 * owned by the desktop/server runtime store instead.
 */
export async function ensureWorkspaceFilesForBootstrap(
  workspace: WorkspaceFileBootstrapTarget,
  options: Parameters<typeof ensureWorkspaceFiles>[2] = {},
): Promise<EnsureWorkspaceFilesResult> {
  if (usesExternalWorkspaceAppFiles(workspace)) return NO_WORKSPACE_FILE_CHANGES;
  return ensureWorkspaceFiles(workspace.path, workspace.preset ?? "starter", options);
}

export async function readRawOpencodeConfig(path: string): Promise<{ exists: boolean; content: string | null }> {
  const hasFile = await exists(path);
  if (!hasFile) {
    return { exists: false, content: null };
  }
  const content = await readFile(path, "utf8");
  return { exists: true, content };
}
