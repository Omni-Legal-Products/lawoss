import { randomUUID } from "node:crypto";
import { open, rename, rm, type FileHandle } from "node:fs/promises";

/** Clean up failed writes only after this caller actually created the file. */
export async function writeExclusive<T>(
  path: string, write: (file: FileHandle) => Promise<T>, mode: number, afterClose?: () => Promise<void>,
): Promise<T> {
  const file = await open(path, "wx", mode);
  try {
    let result: T;
    try { result = await write(file); }
    catch (error) {
      try { await file.close(); }
      catch (closeError) { throw new AggregateError([error, closeError], "Failed to write and close file"); }
      throw error;
    }
    await file.close();
    await afterClose?.();
    return result;
  } catch (error) {
    try { await rm(path, { force: true }); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Failed to clean up partial file"); }
    throw error;
  }
}

/** Publish a closed sibling file, leaving the original untouched on cancellation or conflict. */
export async function atomicWrite(
  path: string,
  write: (file: FileHandle) => Promise<unknown>,
  options: { mode?: number; beforeRename?: () => Promise<void>; signal?: AbortSignal } = {},
): Promise<void> {
  options.signal?.throwIfAborted();
  const temporary = `${path}.tmp-${randomUUID()}`;
  await writeExclusive(temporary, write, options.mode ?? 0o666, async () => {
    await options.beforeRename?.();
    options.signal?.throwIfAborted();
    await rename(temporary, path);
  });
}
