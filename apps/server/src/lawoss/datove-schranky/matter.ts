/** LAWOSS: kam v prípade patrí pošta z datovej schránky (priečinok na nezaradené, komunikácia) a zápis bez prepisu. */
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { ApiError } from "../../errors.js";
import { resolveWorkspaceFilePath } from "../filesystem-boundary.js";
import { stripUnsafeText } from "./isds-runtime.js";
import { INBOX_FOLDERS, parseWorkingProfile, PROFILE_FILE } from "../input-register-runtime.js";

/** Matters created before the working profile existed keep the historical intake folder (as `matter-intake.ts`). */
const LEGACY_INBOX = "00_K_zarazeni";
const DEFAULT_CORRESPONDENCE = "05_Komunikace";

export type Matter = {
  /** Canonical folder of the matter, inside the client's folder. */
  dir: string;
  /** Workspace-relative path with `/`, empty for the client's folder itself. */
  shown: string;
  inbox: string;
  correspondence: string;
};

const key = (name: string) => name.normalize("NFC").toLowerCase();
const slash = (path: string) => path.split(sep).join("/");
const absent = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";

async function profileRoles(dir: string): Promise<Record<string, string> | null> {
  const content = await readFile(join(dir, PROFILE_FILE), "utf8").catch((error: unknown) => { if (absent(error)) return null; throw error; });
  if (content === null) return null;
  try { return parseWorkingProfile(content).roles; }
  catch { throw new ApiError(409, "data_box_matter_profile", `${PROFILE_FILE} of this case is not valid, so the folder for incoming documents is unknown.`); }
}

export async function resolveMatter(root: string, child: string): Promise<Matter> {
  const dir = await resolveWorkspaceFilePath(root, child === "" ? "." : child, { allowRoot: true });
  const info = await lstat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new ApiError(404, "data_box_matter_not_found", "The case folder does not exist.");
  const canonicalRoot = await resolveWorkspaceFilePath(root, ".", { allowRoot: true });
  const roles = await profileRoles(dir);
  const existing = roles ? [] : await readdir(dir);
  const inbox = roles?.inbox ?? existing.find((name) => INBOX_FOLDERS.has(key(name))) ?? LEGACY_INBOX;
  return { dir, shown: slash(relative(canonicalRoot, dir)), inbox, correspondence: roles?.correspondence ?? DEFAULT_CORRESPONDENCE };
}

export const shownPath = (matter: Matter, ...parts: string[]) => [matter.shown, ...parts].filter(Boolean).join("/");

/** A folder inside the matter, created when missing; a link that leaves the client's folder is refused. */
export async function matterFolder(root: string, matter: Matter, folder: string): Promise<string> {
  const canonicalRoot = await resolveWorkspaceFilePath(root, ".", { allowRoot: true });
  const target = await resolveWorkspaceFilePath(canonicalRoot, relative(canonicalRoot, join(matter.dir, folder)));
  await mkdir(target, { recursive: true });
  return target;
}

/** Never replaces a file. The same bytes already in place count as written, so a repeated record converges. */
export async function writeCreateOnly(path: string, bytes: Uint8Array | string): Promise<void> {
  try { await writeFile(path, bytes, { flag: "wx" }); }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    const wanted = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes);
    if (!wanted.equals(await readFile(path))) throw new ApiError(409, "data_box_file_exists", "A different file with this name already exists; nothing was replaced.");
  }
}

/** One line for a person to read from text someone else wrote: no line breaks, control or bidi characters. */
export const plain = (value: string | null | undefined): string => stripUnsafeText(value ?? "").replace(/\s+/g, " ").trim() || "—";

/** One line of Markdown: `plain` without table pipes. */
export const line = (value: string | null | undefined): string => plain((value ?? "").replace(/\|/g, " "));
