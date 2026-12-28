import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { ApiError } from "./errors.js";
import { writeExclusive } from "./lawoss/atomic-write.js";

/** Stream an HTTP body to a caller-owned temporary file, with backpressure. */
export async function receiveRequestFile(request: Request, destination: string | FileHandle, maximum: number) {
  if (Number(request.headers.get("content-length")) > maximum) throw new ApiError(413, "file_too_large", "Files must be at most 1 GiB.");
  const { body, signal } = request;
  if (!body) throw new ApiError(400, "file_empty", "Provide file bytes.");
  const write = async (file: FileHandle) => {
    const reader = body.getReader(), hash = createHash("sha256");
    let size = 0;
    // A disconnected client can leave read() waiting for a chunk indefinitely.
    const cancel = () => reader.cancel().catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    try {
      for (;;) {
        signal.throwIfAborted();
        const next = await reader.read();
        signal.throwIfAborted();
        if (next.done) return { size, sha256: hash.digest("hex") };
        size += next.value.byteLength;
        if (size > maximum) throw new ApiError(413, "file_too_large", "Files must be at most 1 GiB.");
        hash.update(next.value);
        await file.writeFile(next.value);
      }
    } catch (error) {
      await cancel();
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  };
  return typeof destination === "string" ? writeExclusive(destination, write, 0o600) : write(destination);
}
