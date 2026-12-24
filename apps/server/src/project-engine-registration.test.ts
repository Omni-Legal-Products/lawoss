import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerConfig } from "./types.js";
import { registerLocalProject, unregisterWorkspace } from "./routes/workspaces.js";
import { awaitRegisteredEngineProjects, commitRegisteredEngineProjects } from "./project-engine-registration.js";
import { nativeEngineProjectRegistryPath } from "./engine-project.js";
import { nativeEngineLocationApproved } from "./native-engine-project-registry.js";
import { managedEngineSettingsFilePath } from "./legalwork-runtime-config.js";
import { WikiStore } from "./wiki/store.js";

const engineModes = ["managed", "native-project"] satisfies Array<NonNullable<ServerConfig["engineConfigurationMode"]>>;
async function fixture(engineConfigurationMode: NonNullable<ServerConfig["engineConfigurationMode"]>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "legalwork-registration-")));
  const previous = process.env.LEGALWORK_RUNTIME_DB; process.env.LEGALWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  const config: ServerConfig = { configPath: join(root, "server.json"), host: "127.0.0.1", port: 0, token: "fixture", hostToken: "host-fixture", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false, engineConfigurationMode, opencodeBaseUrl: "http://127.0.0.1:1" };
  return { root, config, close: async () => { if (previous === undefined) delete process.env.LEGALWORK_RUNTIME_DB; else process.env.LEGALWORK_RUNTIME_DB = previous; await rm(root, { recursive: true, force: true }); } };
}

test.each(engineModes)("%s new local projects and wikis publish native settings and admission before returning", async mode => {
  const run = await fixture(mode), wiki = new WikiStore(run.config);
  try {
    const project = await registerLocalProject(run.config, { folderPath: join(run.root, "matter"), name: "Matter", preset: "starter" });
    expect(project.persisted).toBe(true);
    for (const name of ["skills", "agents", "commands"]) expect(await stat(join(project.workspace.path, ".opencode", name)).catch(() => null)).toBeNull();
    const registry = nativeEngineProjectRegistryPath(run.config);
    expect(await nativeEngineLocationApproved(registry, project.workspace.path)).toBe(true);
    expect(JSON.parse(await readFile(managedEngineSettingsFilePath(run.config), "utf8")).workspaces[project.workspace.id].directory).toBe(project.workspace.path);
    const created = await wiki.create({ name: "Knowledge", root: join(run.root, "wiki") });
    expect(await nativeEngineLocationApproved(registry, created.root)).toBe(true);
    await wiki.forget(created.id);
    expect(await nativeEngineLocationApproved(registry, created.root)).toBe(false);
    await unregisterWorkspace(run.config, project.workspace);
    expect(JSON.parse(await readFile(registry, "utf8")).projects).toEqual([]);
  } finally { await wiki.close(); await run.close(); }
});

test.each(engineModes)("%s first execution waits for persistence; a failed publication is retried by the next admission", async mode => {
  const run = await fixture(mode);
  let release = () => {}, started = false, admitted = false;
  const wait = new Promise<void>(resolve => { release = resolve; });
  try {
    const save = commitRegisteredEngineProjects(run.config, async () => { started = true; await wait; return true; });
    const admission = awaitRegisteredEngineProjects(run.config).then(() => { admitted = true; });
    await Promise.resolve(); expect(started).toBe(true); expect(admitted).toBe(false);
    release(); await save; await admission; expect(admitted).toBe(true);
    const storage = join(run.root, "broken"); await mkdir(storage); run.config.managedEngineStorageDirectory = join(storage, "not-a-directory");
    const { writeFile } = await import("node:fs/promises"); await writeFile(run.config.managedEngineStorageDirectory, "block publication");
    await expect(commitRegisteredEngineProjects(run.config, async () => true)).rejects.toMatchObject({ code: "project_engine_setup_failed" });
    // Still broken: the retry fails again and admission is refused.
    await expect(awaitRegisteredEngineProjects(run.config)).rejects.toMatchObject({ code: "project_engine_setup_failed" });
    // Fixed: the next admission publishes again by itself; no project save is needed.
    run.config.managedEngineStorageDirectory = join(run.root, "fixed");
    await expect(awaitRegisteredEngineProjects(run.config)).resolves.toBeUndefined();
    await expect(awaitRegisteredEngineProjects(run.config)).resolves.toBeUndefined();
  } finally { release(); await run.close(); }
});

test.each(engineModes)("%s a deferred registration saves the client and the next admission publishes the whole batch once", async mode => {
  const run = await fixture(mode);
  try {
    const add = (name: string, deferPublication?: boolean) => registerLocalProject(run.config, { folderPath: join(run.root, name), name, preset: "starter", deferPublication });
    const first = await add("first", true), second = await add("second", true);
    expect(first.persisted && second.persisted).toBe(true);
    expect(JSON.parse(await readFile(run.config.configPath!, "utf8")).workspaces).toHaveLength(2);
    expect(await stat(managedEngineSettingsFilePath(run.config)).catch(() => null)).toBeNull();
    // Concurrent admissions share one publication and none is admitted before it is done.
    let writes = 0;
    run.config.migrateProjectStorageSessions = async () => { writes += 1; };
    await Promise.all([1, 2, 3].map(async () => {
      await awaitRegisteredEngineProjects(run.config);
      for (const { workspace } of [first, second]) expect(await nativeEngineLocationApproved(nativeEngineProjectRegistryPath(run.config), workspace.path)).toBe(true);
    }));
    expect(writes).toBe(1);
    // The last client of a batch publishes the ones before it.
    const third = await add("third", true), last = await add("last");
    expect(Object.keys(JSON.parse(await readFile(managedEngineSettingsFilePath(run.config), "utf8")).workspaces).sort()).toEqual([first, second, third, last].map(item => item.workspace.id).sort());
  } finally { await run.close(); }
});
