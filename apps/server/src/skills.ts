import { composedSkill, SkillLessonInputSchema } from "./skill-composition.js";
import { cp, lstat, readdir, readFile, realpath, writeFile, mkdir, rm } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import type { SkillItem } from "./types.js";
import { parseFrontmatter, buildFrontmatter } from "./frontmatter.js";
import { exists } from "./utils.js";
import { validateDescription, validateSkillName } from "./validators.js";
import { isMissingWorkspaceRoot, isOutsideWorkspacePath, resolveWorkspaceFilePath } from "./lawoss/filesystem-boundary.js";
import { isIgnoredSkillRoot } from "./lawoss/claude-global-skills.js";
import { ApiError } from "./errors.js";
import { globalSkillsDir, projectSkillsDir } from "./workspace-files.js";
import { BUNDLED_WORKFLOW_NAMES, originalBundledWorkflow } from "./bundled-workflows.js";
import { unchangedCoreSkill } from "./core-bundle.js";

export type SkillWorkspace = string | { path: string; contentPath?: string | null };

// LAWOSS: the canonical boundary is the root that holds the path (visible content or the engine folder).
function skillBoundary(workspace: SkillWorkspace, path: string): string {
  const root = typeof workspace === "string" ? workspace : workspace.path;
  const content = typeof workspace === "string" ? workspace : workspace.contentPath || workspace.path;
  const inside = relative(content, path);
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside)) ? content : root;
}

export type SkippedSkill = { path: string; reason: string };

// 🟡 LAWOSS #540: a skill folder the user cannot read (other owner on a NAS, chmod 000) is an unavailable
// source, never a failure of the whole listing and of the engine start.
const UNREADABLE_SOURCE_CODES = new Set(["EACCES", "EPERM", "ENOTDIR"]);
const isUnreadableSkillSource = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && "code" in error && typeof error.code === "string" && UNREADABLE_SOURCE_CODES.has(error.code);

async function findWorkspaceRoots(workspaceRoot: string): Promise<string[]> {
  const roots: string[] = [];
  let current = resolve(workspaceRoot);
  while (true) {
    roots.push(current);
    const gitPath = join(current, ".git");
    if (await exists(gitPath)) break;
    const parent = resolve(current, "..");
    if (parent === current) break;
    current = parent;
  }
  return roots;
}

const extractTriggerFromBody = (body: string) => {
  const lines = body.split(/\r?\n/);
  let inWhenSection = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^#{1,6}\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#{1,6}\s+/, "").trim();
      inWhenSection = /^when to use$/i.test(heading);
      continue;
    }

    if (!inWhenSection) continue;

    const cleaned = trimmed
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .trim();

    if (cleaned) return cleaned;
  }

  return "";
};

export function resolveHubSkillKind(
  skill: SkillItem | undefined,
  requestedKind: "skill" | "workflow",
  ref: string,
): "skill" | "workflow" {
  if (requestedKind === "workflow" || skill?.kind === "workflow" || ref.startsWith("workflow-")) {
    return "workflow";
  }
  return "skill";
}

async function parseSkillEntry(
  skillPath: string,
  entryName: string,
  scope: "project" | "global",
  skipped?: SkippedSkill[],
  workspaceRoot?: string,
): Promise<SkillItem | null> {
  let parsed: ReturnType<typeof parseFrontmatter>;
  let original = "";
  try {
    const readablePath = workspaceRoot ? await resolveWorkspaceFilePath(workspaceRoot, skillPath) : skillPath;
    original = await readFile(readablePath, "utf8");
    parsed = parseFrontmatter(original);
  } catch (error) {
    console.warn("[skills] Skipped unreadable or malformed skill:", skillPath, error);
    skipped?.push({ path: skillPath, reason: error instanceof Error ? error.message.split("\n")[0]! : "Could not read or parse SKILL.md" });
    return null;
  }
  const { data, body } = parsed;
  const name = typeof data.name === "string" ? data.name : entryName;
  const description = typeof data.description === "string" ? data.description : "";
  // Workflows are user-facing skills. Recognize older corrections without rewriting pinned packages.
  const kind = data.kind === "workflow" || data.workflow_type === "tabular" || name.startsWith("workflow-")
    || await exists(join(dirname(skillPath), "legalwork-extension.json")) ? "workflow" : undefined;
  const workflowType = kind === "workflow" ? "assistant" : undefined;
  const trigger =
    typeof data.trigger === "string"
      ? data.trigger
      : typeof data.when === "string"
        ? data.when
        : extractTriggerFromBody(body);
  try {
    validateSkillName(name);
    validateDescription(description);
  } catch (error) {
    console.warn("[skills] Skipped invalid skill:", skillPath, error instanceof Error ? error.message : error);
    skipped?.push({ path: skillPath, reason: error instanceof Error ? error.message : "Invalid skill metadata" });
    return null;
  }
  return {
    name,
    description,
    path: skillPath,
    scope,
    ...(scope === "global" && await originalBundledWorkflow(name, original) ? { bundledDisplayId: name } : {}),
    trigger: trigger.trim() || undefined,
    ...(kind ? { kind } : {}),
    ...(workflowType ? { workflowType } : {}),
  };
}

export async function listSkillsInDir(dir: string, scope: "project" | "global", skipped?: SkippedSkill[], workspaceRoot?: string, ignore?: (path: string) => Promise<boolean>): Promise<SkillItem[]> {
  // 🟡 LAWOSS: globálne skilly Claude (~/.claude/skills) sa nečítajú (lawoss/claude-global-skills.ts).
  if (isIgnoredSkillRoot(dir)) return [];
  let readableDir = dir;
  if (workspaceRoot) {
    try {
      readableDir = await resolveWorkspaceFilePath(workspaceRoot, dir);
    } catch (error) {
      // LAWOSS: a missing client folder has no skills; it must not fail every client's engine settings.
      if (isMissingWorkspaceRoot(error)) return [];
      if (!isOutsideWorkspacePath(error) && !isUnreadableSkillSource(error)) throw error;
      skipped?.push({ path: dir, reason: error.message });
      return [];
    }
  }
  if (!(await exists(readableDir))) return [];
  let entries: Dirent[];
  try {
    entries = (await readdir(readableDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    // 🟡 LAWOSS #540
    if (!isUnreadableSkillSource(error)) throw error;
    skipped?.push({ path: dir, reason: error.message });
    return [];
  }
  const items: SkillItem[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillPath = join(dir, entry.name, "SKILL.md");
    if (ignore && await ignore(skillPath)) continue;
    if (await exists(skillPath)) {
      // Direct skill: <dir>/<name>/SKILL.md
      const item = await parseSkillEntry(skillPath, entry.name, scope, skipped, workspaceRoot);
      if (item) items.push(item);
    } else {
      // Domain/category folder: <dir>/<domain>/<name>/SKILL.md – scan one level deeper.
      // This supports the convention where global skills are organised as
      //   skills/<domain>/<skill-name>/SKILL.md
      // in addition to the flat   skills/<skill-name>/SKILL.md  layout.
      const domainDir = join(dir, entry.name);
      let subEntries: Dirent[];
      try {
        subEntries = await readdir(workspaceRoot ? await resolveWorkspaceFilePath(workspaceRoot, domainDir) : domainDir, { withFileTypes: true });
      } catch (error) {
        console.warn("[skills] Could not read skill folder:", domainDir, error);
        continue;
      }
      for (const subEntry of subEntries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!subEntry.isDirectory()) continue;
        const subSkillPath = join(domainDir, subEntry.name, "SKILL.md");
        if (!(await exists(subSkillPath))) continue;
        const item = await parseSkillEntry(subSkillPath, subEntry.name, scope, skipped, workspaceRoot);
        if (item) items.push(item);
      }
    }
  }
  return items;
}

// LAWOSS: skills that are the same for every client. A publication of all clients reads them once.
export type SharedSkills = { global: SkillItem[]; core: SkillItem[] };
const listCoreSkills = (coreRoot: string, skipped?: SkippedSkill[]) => listSkillsInDir(join(coreRoot, ".opencode", "skills"), "global", skipped);
export const readSharedSkills = async (coreRoot: string): Promise<SharedSkills> => ({ global: await listGlobalSkills(), core: await listCoreSkills(coreRoot) });

export async function listSkills(workspace: SkillWorkspace, includeGlobal: boolean, skipped?: SkippedSkill[], coreRoot?: string, shared?: SharedSkills): Promise<SkillItem[]> {
  const workspaceRoot = typeof workspace === "string" ? workspace : workspace.path;
  const contentRoot = typeof workspace === "string" ? workspace : workspace.contentPath || workspace.path;
  const roots = [...new Set([workspaceRoot, ...await findWorkspaceRoots(contentRoot)])];
  // Visible workspace packages travel with a wiki and remain editable in its tree.
  // Only scan this workspace, never another wiki or a parent's visible content.
  const items = await listSkillsInDir(join(contentRoot, "Skills"), "project", skipped, contentRoot);
  for (const root of roots) {
    const opencodeDir = join(root, ".opencode", "skills");
    const claudeDir = join(root, ".claude", "skills");
    items.push(...(await listSkillsInDir(opencodeDir, "project", skipped, root,
      coreRoot ? path => unchangedCoreSkill(root, path, coreRoot) : undefined)));
    items.push(...(await listSkillsInDir(claudeDir, "project", skipped, root)));
    items.push(...(await listSkillsInDir(join(root, ".agents", "skills"), "project", skipped, root)));
  }

  if (includeGlobal) {
    items.push(...shared?.global ?? await listGlobalSkills(skipped));
  } else {
    // Remote clients also get shipped workflows, without listing the host's
    // other personal workflows or skills.
    for (const name of BUNDLED_WORKFLOW_NAMES) {
      const path = join(globalSkillsDir(), name, "SKILL.md");
      if (!(await exists(path))) continue;
      const item = await parseSkillEntry(path, name, "global", skipped);
      if (item) items.push(item);
    }
  }

  // App-owned defaults are available to every project, including clients that
  // cannot list the server owner's personal library. Authored overrides win.
  if (coreRoot) items.push(...shared?.core ?? await listCoreSkills(coreRoot, skipped));

  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.name)) return false;
    seen.add(item.name);
    return true;
  });
}

/** The app's shared library, without arbitrary project or ancestor discovery. */
export async function listGlobalSkills(skipped?: SkippedSkill[]): Promise<SkillItem[]> {
  const items: SkillItem[] = [];
  for (const directory of [globalSkillsDir(), join(homedir(), ".claude", "skills"), join(homedir(), ".agents", "skills"), join(homedir(), ".agent", "skills")]) {
    items.push(...await listSkillsInDir(directory, "global", skipped));
  }
  const seen = new Set<string>();
  return items.filter(item => !seen.has(item.name) && Boolean(seen.add(item.name)));
}

/**
 * Where a skill/workflow is written.
 *
 * "project" is this workspace's .opencode/skills. "global" is the shared
 * library the desktop Skills and Workflows screens list and the engine loads
 * for every workspace — anything created for the firm (rather than for one
 * repository) belongs there, or it never shows up in the app.
 */
export type SkillScope = "project" | "global";

export function skillsDirForScope(workspaceRoot: string, scope: SkillScope): string {
  return scope === "global" ? globalSkillsDir() : projectSkillsDir(workspaceRoot);
}

export async function skillPathForScope(workspace: SkillWorkspace, scope: SkillScope, name: string): Promise<string> {
  validateSkillName(name);
  const workspaceRoot = typeof workspace === "string" ? workspace : workspace.path;
  const visible = join(typeof workspace === "string" ? workspace : workspace.contentPath || workspace.path, "Skills", name, "SKILL.md");
  if (scope === "project" && await exists(visible)) return visible;
  if (scope === "project") {
    const existing = (await listSkills(workspace, false)).find(skill => skill.scope === "project" && skill.name === name);
    if (existing) return existing.path;
  }
  return join(skillsDirForScope(workspaceRoot, scope), name, "SKILL.md");
}

export type UpsertSkillPayload = {
  name: string;
  content: string;
  description?: string;
  /** Defaults to "project" so existing callers keep writing into the workspace. */
  scope?: SkillScope;
  lesson?: unknown;
};

export function buildSkillContent(payload: UpsertSkillPayload): { name: string; content: string } {
  const name = payload.name.trim();
  validateSkillName(name);
  if (!payload.content) {
    throw new ApiError(400, "invalid_skill_content", "Skill content is required");
  }

  let content = payload.content;
  const { data, body } = parseFrontmatter(payload.content);
  if (Object.keys(data).length > 0) {
    const frontmatterName = typeof data.name === "string" ? data.name : "";
    const frontmatterDescription = typeof data.description === "string" ? data.description : "";
    if (frontmatterName && frontmatterName !== name) {
      throw new ApiError(400, "invalid_skill_name", "Skill frontmatter name must match payload name");
    }
    validateDescription(frontmatterDescription || payload.description);
    const nextDescription = frontmatterDescription || payload.description || "";
    const frontmatter = buildFrontmatter({
      ...data,
      name,
      description: nextDescription,
    });
    content = frontmatter + body.replace(/^\n/, "");
  } else {
    validateDescription(payload.description);
    const frontmatter = buildFrontmatter({ name, description: payload.description });
    content = frontmatter + payload.content.replace(/^\n/, "");
  }

  return {
    name,
    content: content.endsWith("\n") ? content : content + "\n",
  };
}

export async function upsertSkill(
  workspace: SkillWorkspace,
  payload: UpsertSkillPayload,
  coreRoot?: string,
): Promise<{ path: string; action: "added" | "updated"; scope: SkillScope }> {
  const workspaceRoot = typeof workspace === "string" ? workspace : workspace.path;
  const lesson = payload.lesson === undefined ? null : SkillLessonInputSchema.parse(payload.lesson);
  const dependency = lesson ? await composedSkill(workspace, lesson.base, false, coreRoot) : null;
  if (dependency?.chain.some(item => item.name === payload.name)) throw new ApiError(422, "skill_cycle", "A skill cannot extend itself or its descendants.");
  const skill = buildSkillContent(payload);
  const scope: SkillScope = payload.scope === "global" ? "global" : "project";

  const requestedPath = await skillPathForScope(workspace, scope, skill.name);
  // LAWOSS: projektový skill sa zapisuje len cez kanonickú hranicu workspace (#142).
  const boundary = skillBoundary(workspace, requestedPath);
  const skillDir = scope === "project" ? await resolveWorkspaceFilePath(boundary, dirname(requestedPath)) : dirname(requestedPath);
  const skillPath = join(skillDir, "SKILL.md");
  const existed = await exists(skillPath);
  if (lesson && existed) throw new ApiError(409, "skill_exists", "Choose a new name for this correction to preserve the existing skill.");
  if (coreRoot && !lesson) {
    const source = join(coreRoot, ".opencode", "skills", skill.name, "SKILL.md");
    const selected = (await listSkills(workspace, true, undefined, coreRoot)).find(item => item.name === skill.name);
    if (selected?.path === source) {
      // An explicit edit creates a complete override, including its helpers.
      // Project startup never calls this path. Preserve malformed/linked user
      // packages rather than overwriting them while cloning the shared default.
      for (const path of [skillDir, dirname(skillDir), dirname(dirname(skillDir))]) {
        const info = await lstat(path).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
        if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new ApiError(409, "skill_override_conflict", "Choose another skill name: its destination must be an ordinary folder.");
      }
      // skillDir is canonical (resolveWorkspaceFilePath); compare it with the canonical root, not a symlinked spelling.
      if (await exists(skillDir) && (scope !== "project" || !await unchangedCoreSkill(await realpath(workspaceRoot), skillPath, coreRoot))) {
        throw new ApiError(409, "skill_override_conflict", "Choose another skill name to preserve the existing package.");
      }
      await cp(dirname(source), skillDir, { recursive: true });
    }
  }
  await mkdir(skillDir, { recursive: true });
  // LAWOSS: the created folder is checked again before the write (#142).
  if (scope === "project") await resolveWorkspaceFilePath(skillBoundary(workspace, skillPath), skillPath);
  if (lesson && dependency) {
    const base = dependency.chain.find(item => item.name === lesson.base)!;
    const pinned = { ...lesson, baseHash: base.hash, createdAt: new Date().toISOString() };
    skill.content += `\n## Extends ${lesson.base}\n\nBefore using this skill, call legalwork_skill_load with name=${lesson.base}. It resolves the base and applicable extensions and checks pinned versions. If the dependency changed, stop and review the correction.\n\n### Applies when\n${lesson.appliesWhen}\n\n### Expert correction\n${lesson.correction}\n\n### Regression examples\n${lesson.examples.map(example => `- Input: ${example.input}\n  Expected: ${example.expected}`).join("\n")}\n`;
    await writeFile(join(skillDir, "legalwork-extension.json"), JSON.stringify(pinned, null, 2) + "\n", { flag: "wx" });
  }
  await writeFile(skillPath, skill.content, "utf8");
  return { path: requestedPath, action: existed ? "updated" : "added", scope };
}

export async function deleteSkill(workspace: SkillWorkspace, name: string): Promise<{ path: string }> {
  const trimmed = name.trim();
  validateSkillName(trimmed);
  const requested = dirname(await skillPathForScope(workspace, "project", trimmed));
  const flatDir = await resolveWorkspaceFilePath(skillBoundary(workspace, requested), requested, { preserveLeaf: true });
  if (await exists(await resolveWorkspaceFilePath(skillBoundary(workspace, requested), join(flatDir, "SKILL.md")))) {
    await rm(flatDir, { recursive: true, force: true });
    return { path: requested };
  }
  // Nested layout: skills/<domain>/<name>/SKILL.md (e.g. skills installed by
  // marketplace plugin bundles are namespaced under a plugin folder). Listing
  // supports this layout, so deletion must resolve it the same way.
  const items = await listSkills(workspace, false);
  const item = items.find((skill) => skill.name === trimmed && skill.scope === "project");
  if (!item) {
    throw new ApiError(404, "skill_not_found", `Skill not found: ${trimmed}`);
  }
  const skillDir = await resolveWorkspaceFilePath(skillBoundary(workspace, item.path), dirname(item.path), { preserveLeaf: true });
  await rm(skillDir, { recursive: true, force: true });
  return { path: dirname(item.path) };
}
