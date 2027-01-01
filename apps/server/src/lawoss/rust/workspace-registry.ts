/**
 * LAWOSS (WP 2.2, ADR 0029): snímek registra projektov pre Rust server (`lawoss-server`).
 *
 * `config.workspaces` a `config.authorizedRoots` mení za behu viac miest (projekty, wiki,
 * desktopový host). Rust ich preto nečíta zo `server.json`, ale z tohto snímku, ktorý Node
 * prepíše synchrónne pri každom priradení. Vlastnosti sa nikde nemenia na mieste (`push`),
 * len priradením, takže prístupová vlastnosť zachytí každú zmenu skôr, ako Node odpovie.
 *
 * Rust snímok berie len ako dôkaz: keď chýba, je poškodený alebo projekt nepozná, požiadavku
 * vybaví Node. Súbor obsahuje cesty k spisom, preto má práva 0600.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isTimekeepingProject } from "../../native-shared-values.js";
import { runtimeStorageDir } from "../../runtime-opencode-config-store.js";
import type { ServerConfig, WorkspaceInfo } from "../../types.js";

export const RUST_REGISTRY_FILE = "lawoss-rust-registry.json";
export const RUST_REGISTRY_VERSION = 1;

let generation = 0;

export function rustRegistrySnapshot(config: ServerConfig) {
  return {
    version: RUST_REGISTRY_VERSION,
    pid: process.pid,
    generation,
    readOnly: config.readOnly === true,
    authorizedRoots: [...config.authorizedRoots],
    workspaces: config.workspaces.map((workspace: WorkspaceInfo) => ({
      id: workspace.id,
      path: resolve(workspace.path),
      timekeeping: isTimekeepingProject(workspace),
      // The wiki store renames its workspace in place (no assignment reaches the accessor), so
      // a wiki name could go stale here: leave it out and let Rust defer name-dependent routes.
      ...(workspace.preset === "wiki" ? {} : { name: workspace.name }),
    })),
  };
}

function write(config: ServerConfig) {
  generation += 1;
  try {
    const dir = runtimeStorageDir(config);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = join(dir, RUST_REGISTRY_FILE);
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(rustRegistrySnapshot(config))}\n`, { mode: 0o600 });
    renameSync(temp, target);
  } catch (error) {
    console.warn("[lawoss-rust] Workspace registry snapshot failed", error);
  }
}

/** Publishes the registry now and after every later assignment; returns the uninstall. */
export function publishWorkspaceRegistry(config: ServerConfig): () => void {
  const keys = ["workspaces", "authorizedRoots"] as const;
  const values = { workspaces: config.workspaces, authorizedRoots: config.authorizedRoots };
  for (const key of keys) {
    Object.defineProperty(config, key, {
      configurable: true,
      enumerable: true,
      get: () => values[key],
      set: (next) => { values[key] = next; write(config); },
    });
  }
  write(config);
  return () => {
    // A stopped server must not leave a snapshot that a later Rust front could trust.
    // Only our own snapshot: a newer server on the same runtime directory may already own it.
    try {
      const target = join(runtimeStorageDir(config), RUST_REGISTRY_FILE);
      if (JSON.parse(readFileSync(target, "utf8")).pid === process.pid) rmSync(target, { force: true });
    } catch { /* missing or unreadable: nothing of ours to remove */ }
    for (const key of keys) Object.defineProperty(config, key, { configurable: true, enumerable: true, writable: true, value: values[key] });
  };
}
