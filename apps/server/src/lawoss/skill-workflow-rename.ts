import { lstat, rename } from "node:fs/promises";
import { basename } from "node:path";
import { ApiError } from "../errors.js";
import { renameWithRetry, type AsyncRenameOptions } from "./windows-rename-retry.js";

async function requireFreeDestination(to: string) {
  try {
    await lstat(to);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  throw new ApiError(409, "workflow_exists", `A workflow named ${basename(to)} already exists.`);
}

// Windows can report a sharing conflict as EPERM (-4048). Never retry a
// permission probe, an unrelated EPERM or an explicit access denial.
function possibleSharingConflict(error: unknown) {
  return error instanceof Error && "syscall" in error && error.syscall === "rename" &&
    "code" in error && (error.code === "EBUSY" ||
      (error.code === "EPERM" && "errno" in error && error.errno === -4048));
}

export async function renameSkillDirectory(from: string, to: string, options: Omit<AsyncRenameOptions, "deadlineMs"> = {}) {
  const move = options.rename ?? rename;
  await requireFreeDestination(to);
  if ((options.platform ?? process.platform) !== "win32") return move(from, to);

  const source = await lstat(from, { bigint: true });
  if (!source.isDirectory() || !source.ino) return move(from, to);
  let retries = 0;
  await renameWithRetry(from, to, {
    ...options,
    deadlineMs: 500,
    now: options.now ?? (() => performance.now()),
    canRetry: (error) => possibleSharingConflict(error) && ++retries <= 6,
    beforeRetry: async (cause) => {
      const current = await lstat(from, { bigint: true });
      if (!current.isDirectory() || current.dev !== source.dev || current.ino !== source.ino) throw cause;
      await requireFreeDestination(to);
    },
  });
}
