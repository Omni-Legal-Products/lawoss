import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishWorkspaceRegistry, RUST_REGISTRY_FILE } from "./workspace-registry.ts";

test("the registry snapshot follows every assignment and is removed only by its owner", () => {
  const dir = mkdtempSync(join(tmpdir(), "lawoss-rust-registry-"));
  const previous = process.env.LEGALWORK_RUNTIME_DB;
  delete process.env.LEGALWORK_RUNTIME_DB;
  try {
    const config: any = { configPath: join(dir, "server.json"), readOnly: false, authorizedRoots: [dir], workspaces: [{ id: "a", path: dir, preset: "starter" }] };
    const file = join(dir, RUST_REGISTRY_FILE);
    const read = () => JSON.parse(readFileSync(file, "utf8"));
    const stop = publishWorkspaceRegistry(config);
    expect(read().workspaces).toEqual([{ id: "a", path: dir, timekeeping: false }]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    config.workspaces = [...config.workspaces, { id: "b", path: join(dir, "b"), preset: "starter" }];
    config.authorizedRoots = [];
    expect(read().workspaces.map((w: any) => w.id)).toEqual(["a", "b"]);
    expect(read().authorizedRoots).toEqual([]);
    expect({ ...config }.workspaces).toHaveLength(2);
    // A newer server took over the directory: our stop must leave its snapshot alone.
    writeFileSync(file, JSON.stringify({ ...read(), pid: process.pid + 1 }));
    stop();
    expect(existsSync(file)).toBe(true);
    config.workspaces = [];
    expect(read().pid).toBe(process.pid + 1);
    const stop2 = publishWorkspaceRegistry(config);
    stop2();
    expect(existsSync(file)).toBe(false);
  } finally {
    if (previous !== undefined) process.env.LEGALWORK_RUNTIME_DB = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
