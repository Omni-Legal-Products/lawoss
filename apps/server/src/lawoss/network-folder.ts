import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** `\\server\share\…`, also what realpath returns for a mapped drive letter. `\\?\C:\…` is a local path. */
export function isUncPath(path: string): boolean {
  return /^\\\\(?:\?\\UNC\\|[^\\?.])/i.test(path);
}

/** Whether `df -P <path>` names a remote source: `//host/share`, `host:/export` or a WebDAV address. Null when unreadable. */
export function isNetworkSource(output: string): boolean | null {
  const line = output.trim().split(/\r?\n/).at(-1) ?? "";
  const source = /^(.+?)\s+(?:\d+|-)\s+(?:\d+|-)\s+(?:\d+|-)\s/.exec(line)?.[1];
  return source === undefined ? null : /^(?:\/\/|https?:\/\/|[^/\s]+:\/)/i.test(source);
}

/**
 * Whether a folder is on a network share, from volume metadata only. A folder
 * we cannot inspect counts as one, so nothing is rewritten there unasked.
 */
export async function isNetworkFolder(path: string): Promise<boolean> {
  try {
    const canonical = await realpath(resolve(path));
    if (process.platform === "win32") return isUncPath(canonical);
    const { stdout } = await exec("/bin/df", ["-P", canonical], { timeout: 5_000 });
    return isNetworkSource(stdout) ?? true;
  } catch {
    return true;
  }
}
