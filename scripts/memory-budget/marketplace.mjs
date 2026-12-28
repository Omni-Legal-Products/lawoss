import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Git supplies the benchmark fixture. Its I/O must not stall process sampling.
// Match the Marketplace importer's six outstanding reads, running one at a time.
export function marketplaceGit(repository, run = promisify(execFile)) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let queue = Promise.resolve(), pending = 0;
  const done = () => { pending--; };
  async function read(...args) {
    signal.throwIfAborted();
    if (pending >= 6) throw new Error("Marketplace Git queue full");
    pending++;
    const request = queue.then(async () => {
      signal.throwIfAborted();
      const { stdout } = await run("git", ["-C", repository, ...args], {
        encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: 30_000, windowsHide: true, signal,
      });
      return stdout;
    });
    queue = request.then(done, done);
    return request;
  }
  return {
    read,
    close() {
      lifetime.abort(new Error("Marketplace Git closed"));
      return queue;
    },
  };
}
