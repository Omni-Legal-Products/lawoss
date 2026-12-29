import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { mkdtemp, mkdir, readdir, readFile, readlink, realpath, symlink, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createWorkspaceStore } from "./workspace-store.mjs";
import { importWorkspaceConfigToServer } from "./workspace-import-config.mjs";
import { useOfficialEngineSelection } from "../../../lawoss/testing/official-engine-selection.mjs";

// LAWOSS v2: one test imports runtime.mjs only for its path helper; the engine
// selector must not depend on build output this job does not prepare.
test.after(await useOfficialEngineSelection());

// A local server registry must never participate in recovery for a temporary store.
const priorServerConfig = process.env.LEGALWORK_SERVER_CONFIG;
const registryRoot = await mkdtemp(path.join(tmpdir(), "lawoss-store-registry-"));
process.env.LEGALWORK_SERVER_CONFIG = path.join(registryRoot, "server.json");
test.after(async () => {
  if (priorServerConfig === undefined) delete process.env.LEGALWORK_SERVER_CONFIG;
  else process.env.LEGALWORK_SERVER_CONFIG = priorServerConfig;
  await rm(registryRoot, { recursive: true, force: true });
});

function workspaceIdForPath(workspacePath) {
  return `ws_${createHash("sha256").update(workspacePath).digest("hex").slice(0, 12)}`;
}

function createTestStore(root, userData) {
  return createWorkspaceStore({
    app: { getPath: (name) => name === "userData" ? userData : root },
    defaultDenBaseUrl: "https://example.test",
    defaultRequireSignin: false,
    forceRequireSignin: false,
  });
}

async function snapshotTree(root) {
  const snapshot = [];
  async function visit(directory, relativeDirectory = "") {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relativePath = path.join(relativeDirectory, entry.name);
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        snapshot.push([relativePath, "directory"]);
        await visit(absolutePath, relativePath);
      } else if (entry.isSymbolicLink()) {
        snapshot.push([relativePath, "symlink", await readlink(absolutePath)]);
      } else {
        snapshot.push([relativePath, "file", (await readFile(absolutePath)).toString("hex")]);
      }
    }
  }
  await visit(root);
  return snapshot;
}

test("recovers empty desktop workspace state from token store paths", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "legalwork-workspace-store-"));
  const userData = path.join(root, "userData");
  const oldWorkspace = path.join(root, "old-workspace");
  await mkdir(oldWorkspace, { recursive: true });
  const oldWorkspaceReal = await realpath(oldWorkspace);
  await mkdir(userData, { recursive: true });

  await writeFile(
    path.join(userData, "legalwork-workspaces.json"),
    JSON.stringify({ selectedId: "ws_missing", activeId: "ws_missing", watchedId: null, workspaces: [] }),
    "utf8",
  );
  await writeFile(
    path.join(userData, "legalwork-server-tokens.json"),
    JSON.stringify({
      version: 1,
      workspaces: {
        "": { updatedAt: 3 },
        [oldWorkspace]: { updatedAt: 2 },
        [path.join(root, "missing")]: { updatedAt: 4 },
      },
    }),
    "utf8",
  );

  const previous = process.env.LEGALWORK_SERVER_CONFIG;
  process.env.LEGALWORK_SERVER_CONFIG = path.join(root, "missing-server.json");
  try {
    const store = createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? userData : root },
      defaultDenBaseUrl: "https://example.test",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });

    const state = await store.readWorkspaceState();
    assert.equal(state.workspaces.length, 1);
    assert.equal(state.workspaces[0].path, oldWorkspaceReal);
    assert.equal(state.selectedId, state.workspaces[0].id);
    assert.equal(state.watchedId, state.workspaces[0].id);

    const persisted = JSON.parse(await readFile(path.join(userData, "legalwork-workspaces.json"), "utf8"));
    assert.equal(persisted.workspaces.length, 1);
    assert.equal(persisted.selectedWorkspaceId, state.workspaces[0].id);
  } finally {
    if (previous === undefined) delete process.env.LEGALWORK_SERVER_CONFIG;
    else process.env.LEGALWORK_SERVER_CONFIG = previous;
  }
});

test("prefers server config workspaces when desktop state is empty", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "legalwork-workspace-store-"));
  const userData = path.join(root, "userData");
  const oldWorkspace = path.join(root, "server-workspace");
  const serverConfig = path.join(root, "server.json");
  await mkdir(oldWorkspace, { recursive: true });
  await mkdir(userData, { recursive: true });
  const oldWorkspaceReal = await realpath(oldWorkspace);

  await writeFile(
    path.join(userData, "legalwork-workspaces.json"),
    JSON.stringify({ selectedId: "", activeId: null, watchedId: null, workspaces: [] }),
    "utf8",
  );
  await writeFile(
    serverConfig,
    JSON.stringify({ workspaces: [{ path: oldWorkspace, name: "From Server" }] }),
    "utf8",
  );
  await writeFile(
    path.join(userData, "legalwork-server-tokens.json"),
    JSON.stringify({ version: 1, workspaces: { [path.join(root, "other")]: { updatedAt: 9 } } }),
    "utf8",
  );

  const previous = process.env.LEGALWORK_SERVER_CONFIG;
  process.env.LEGALWORK_SERVER_CONFIG = serverConfig;
  try {
    const store = createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? userData : root },
      defaultDenBaseUrl: "https://example.test",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });

    const state = await store.readWorkspaceState();
    assert.equal(state.workspaces.length, 1);
    assert.equal(state.workspaces[0].path, oldWorkspaceReal);
    assert.equal(state.workspaces[0].name, "From Server");
  } finally {
    if (previous === undefined) delete process.env.LEGALWORK_SERVER_CONFIG;
    else process.env.LEGALWORK_SERVER_CONFIG = previous;
  }
});

test("archives legacy remote registrations without exposing credentials or losing them on local edits", async (t) => {
  const { userData, store } = await isolatedStore(t);
  const remote = { id: "rem_old", name: "Old worker", workspaceType: "remote", baseUrl: "https://retired.example", legalworkToken: "preserve-secret" };
  const local = { id: "ws_local", name: "Local", path: userData, workspaceType: "local" };
  const registry = path.join(userData, "legalwork-workspaces.json");
  await writeFile(registry, JSON.stringify({ recoveryCompleted: true, selectedId: remote.id, activeId: remote.id, workspaces: [remote, local] }));
  const state = await store.readWorkspaceState();
  assert.deepEqual(state.workspaces, [local]);
  assert.equal(state.selectedId, local.id);
  assert.match(state.warnings[0], /no longer supported/);
  assert.ok(!JSON.stringify(state).includes("preserve-secret"));
  await store.updateWorkspaceDisplayName({ workspaceId: local.id, displayName: "Renamed" });
  const saved = JSON.parse(await readFile(registry, "utf8"));
  assert.deepEqual(saved.workspaces.find(entry => entry.id === remote.id), remote);
  assert.equal(saved.workspaces.find(entry => entry.id === local.id).displayName, "Renamed");
  assert.deepEqual((await store.readWorkspaceState()).workspaces.map(entry => entry.id), [local.id]);
});

test("a registry containing only retired workers stays recoverable and has no active project", async t => {
  const { userData, store } = await isolatedStore(t);
  const registry = path.join(userData, "legalwork-workspaces.json");
  const remote = { id: "rem_only", workspaceType: "remote", legalworkToken: "archived-secret" };
  await writeFile(registry, JSON.stringify({ recoveryCompleted: true, selectedId: remote.id, watchedId: remote.id, activeId: remote.id, workspaces: [remote] }));
  const state = await store.readWorkspaceState();
  assert.deepEqual(state.workspaces, []);
  assert.equal(state.selectedId, "");
  assert.equal(state.activeId, null);
  assert.equal(state.watchedId, null);
  assert.ok(state.warnings[0].includes(registry));
  assert.deepEqual(JSON.parse(await readFile(registry, "utf8")).workspaces, [remote]);
});

test("registers an existing canonical workspace without changing its files and persists it across restart", async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "legalwork-workspace-store-existing-")));
  const userData = path.join(root, "userData");
  const officePath = path.join(root, "office");
  const matterPath = path.join(root, "matter");
  const matterProfilePath = path.join(matterPath, ".lawoss", "memory-profile.json");
  await mkdir(userData, { recursive: true });
  await mkdir(officePath, { recursive: true });
  await mkdir(path.dirname(matterProfilePath), { recursive: true });
  await mkdir(path.join(matterPath, "documents", "nested"), { recursive: true });
  await writeFile(path.join(matterPath, "sentinel.txt"), "SYNTHETIC MATTER SENTINEL\n", "utf8");
  await writeFile(path.join(matterPath, "documents", "nested", "bytes.bin"), Buffer.from([0, 1, 2, 254, 255]));
  await writeFile(matterProfilePath, '{"version":1,"matterId":"SYNTHETIC"}\n', "utf8");
  const officeRealPath = await realpath(officePath);
  const matterRealPath = await realpath(matterPath);
  const officeId = workspaceIdForPath(officeRealPath);
  const matterId = workspaceIdForPath(matterRealPath);
  const statePath = path.join(userData, "legalwork-workspaces.json");
  const officeState = {
    selectedId: officeId,
    activeId: officeId,
    watchedId: officeId,
    workspaces: [{ id: officeId, name: "Office", path: officeRealPath, preset: "starter", workspaceType: "local" }],
  };
  await writeFile(statePath, `${JSON.stringify(officeState, null, 2)}\n`, "utf8");

  const store = createTestStore(root, userData);
  const selectedOnly = await store.setSelectedWorkspace(matterId);
  // LAWOSS: od v0.2.9 výber neregistrovaného ID nič nemení (upstream ochrana pred vzkriesením projektu).
  assert.equal(selectedOnly.selectedId, officeId);
  assert.deepEqual(selectedOnly.workspaces.map((workspace) => workspace.id), [officeId]);
  await writeFile(statePath, `${JSON.stringify(officeState, null, 2)}\n`, "utf8");

  const matterBefore = await snapshotTree(matterRealPath);
  const registered = await store.createWorkspace({
    folderPath: matterRealPath,
    name: "Same title",
    preset: "starter",
    registerExisting: true,
  });
  assert.deepEqual(registered.workspaces.map((workspace) => workspace.id), [officeId, matterId]);
  assert.deepEqual(registered.workspaces.find((workspace) => workspace.id === matterId), {
    id: matterId,
    name: "Same title",
    path: matterRealPath,
    contentPath: null,
    previousPath: null,
    preset: "starter",
    workspaceType: "local",
    baseUrl: null,
    directory: null,
    displayName: "Same title",
    appFiles: "inside",
    sandboxBackend: null,
    sandboxRunId: null,
    sandboxContainerName: null,
  });
  assert.equal(registered.selectedId, matterId);
  assert.equal(registered.activeId, matterId);
  assert.equal(registered.watchedId, matterId);
  assert.deepEqual(await snapshotTree(matterRealPath), matterBefore);
  assert.equal(matterBefore.some(([entry]) => entry === ".opencode"), false);

  const persisted = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(persisted.workspaces.filter((workspace) => workspace.id === matterId).length, 1);
  assert.equal(persisted.selectedId, matterId);
  assert.equal(persisted.selectedWorkspaceId, matterId);
  assert.equal(persisted.activeId, matterId);
  assert.equal(persisted.watchedId, matterId);
  assert.equal(persisted.watchedWorkspaceId, matterId);

  const renamed = await store.updateWorkspaceDisplayName({
    workspaceId: matterId,
    displayName: "Renamed matter",
  });
  const renamedWorkspace = renamed.workspaces.find((workspace) => workspace.id === matterId);
  assert.deepEqual(
    { name: renamedWorkspace?.name, displayName: renamedWorkspace?.displayName },
    { name: "Same title", displayName: "Renamed matter" },
  );

  const restarted = createTestStore(root, userData);
  const afterRestart = await restarted.readWorkspaceState();
  assert.deepEqual(afterRestart.workspaces.map((workspace) => workspace.id), [officeId, matterId]);
  assert.equal(afterRestart.selectedId, matterId);
  assert.equal(afterRestart.activeId, matterId);
  assert.equal(afterRestart.watchedId, matterId);

  const retry = await restarted.createWorkspace({ folderPath: matterRealPath, name: "Replacement title", preset: "starter", registerExisting: true });
  assert.equal(retry.workspaces.filter((workspace) => workspace.id === matterId).length, 1);
  assert.deepEqual(
    retry.workspaces.find((workspace) => workspace.id === matterId),
    renamedWorkspace,
  );
  assert.deepEqual(await snapshotTree(matterRealPath), matterBefore);

  const stateBeforeInvalidInputs = await readFile(statePath, "utf8");
  const filePath = path.join(root, "not-a-directory.txt");
  await writeFile(filePath, "file\n", "utf8");
  // A cross-drive path.relative(cwd, target) can return an absolute Windows path.
  const relativeMatterPath = path.relative(path.dirname(matterRealPath), matterRealPath);
  assert.equal(path.isAbsolute(relativeMatterPath), false);
  const invalidInputs = [
    { folderPath: path.join(root, "missing"), registerExisting: true },
    { folderPath: filePath, registerExisting: true },
    { folderPath: relativeMatterPath, registerExisting: true },
    { folderPath: matterRealPath, registerExisting: "true" },
  ];
  for (const input of invalidInputs) {
    await assert.rejects(() => restarted.createWorkspace(input));
    assert.equal(await readFile(statePath, "utf8"), stateBeforeInvalidInputs);
    assert.deepEqual(await snapshotTree(matterRealPath), matterBefore);
  }

  await t.test("native registration rejects directory aliases when supported", async (t) => {
    const aliasPath = path.join(root, "matter-alias");
    try {
      await symlink(matterRealPath, aliasPath, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && ["EACCES", "EPERM", "ENOTSUP"].includes(String(error.code))) {
        t.skip(`directory alias capability unavailable (${String(error.code)})`);
        return;
      }
      throw error;
    }
    await assert.rejects(() => restarted.createWorkspace({ folderPath: aliasPath, registerExisting: true }));
    assert.equal(await readFile(statePath, "utf8"), stateBeforeInvalidInputs);
    assert.deepEqual(await snapshotTree(matterRealPath), matterBefore);
  });

  const defaultCreatePath = path.join(root, "default-create");
  await restarted.createWorkspace({ folderPath: defaultCreatePath, name: "Default" });
  assert.equal((await snapshotTree(defaultCreatePath)).some(([entry]) => entry === ".opencode"), true);
  const falseCreatePath = path.join(root, "false-create");
  await restarted.createWorkspace({ folderPath: falseCreatePath, name: "False", registerExisting: false });
  assert.equal((await snapshotTree(falseCreatePath)).some(([entry]) => entry === ".opencode"), true);
});

test("outside app files persist across native registration and restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "legalwork-workspace-app-files-"));
  const userData = path.join(root, "userData");
  const client = path.join(root, "client");
  await mkdir(userData, { recursive: true });
  await mkdir(client, { recursive: true });
  const clientRealPath = await realpath(client);
  await writeFile(path.join(clientRealPath, "brief.txt"), "Original client data", "utf8");

  const store = createTestStore(root, userData);
  const created = await store.createWorkspace({
    folderPath: clientRealPath,
    name: "Existing client",
    preset: "starter",
    registerExisting: true,
    appFiles: "outside",
  });
  const id = workspaceIdForPath(clientRealPath);
  assert.equal(created.workspaces.find((workspace) => workspace.id === id)?.appFiles, "outside");
  assert.deepEqual(await snapshotTree(clientRealPath), [["brief.txt", "file", Buffer.from("Original client data").toString("hex")]]);
  await assert.rejects(
    () => store.readWorkspaceLegalworkConfig(clientRealPath),
    /unsupported in outside app-files mode/,
  );
  await assert.rejects(
    () => store.writeWorkspaceLegalworkConfig(clientRealPath, { version: 1 }),
    /unsupported in outside app-files mode/,
  );
  await assert.rejects(
    () => store.createWorkspace({ folderPath: clientRealPath, name: "Unsafe initializer" }),
    /registered without initialization/,
  );
  assert.deepEqual(await snapshotTree(clientRealPath), [["brief.txt", "file", Buffer.from("Original client data").toString("hex")]]);

  await store.updateWorkspaceDisplayName({ workspaceId: id, displayName: "Mapped client" });

  const restarted = createTestStore(root, userData);
  const state = await restarted.readWorkspaceState();
  assert.deepEqual(
    state.workspaces.find((workspace) => workspace.id === id)?.appFiles,
    "outside",
  );
  const repeated = await restarted.createWorkspace({
    folderPath: clientRealPath,
    name: "Replacement client name",
    preset: "starter",
    registerExisting: true,
  });
  assert.deepEqual(
    repeated.workspaces.find((workspace) => workspace.id === id),
    state.workspaces.find((workspace) => workspace.id === id),
  );
  assert.deepEqual(await snapshotTree(clientRealPath), [["brief.txt", "file", Buffer.from("Original client data").toString("hex")]]);
});

test("selecting a server-created project persists it across desktop restart without replacing project metadata", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "legalwork-project-register-"));
  const userData = path.join(root, "userData"), serverConfig = path.join(root, "server.json");
  const project = path.join(root, "New project"), metadata = path.join(project, ".opencode/legalwork.json");
  await mkdir(path.dirname(metadata), { recursive: true });
  await mkdir(userData, { recursive: true });
  await writeFile(metadata, JSON.stringify({ project: { fields: [{ name: "Matter", value: "42" }] } }));
  await writeFile(serverConfig, JSON.stringify({ workspaces: [
    { id: "ws_unrelated", path: root, name: "Unrelated" },
    { id: "ws_new", path: project, name: "New project", projectOrder: 0 },
  ] }));
  await writeFile(path.join(userData, "legalwork-workspaces.json"), JSON.stringify({ workspaces: [{ id: "ws_old", path: root, name: "Existing", workspaceType: "local" }], selectedId: "ws_old" }));
  const previous = process.env.LEGALWORK_SERVER_CONFIG;
  process.env.LEGALWORK_SERVER_CONFIG = serverConfig;
  try {
    const options = { app: { getPath: (name) => name === "userData" ? userData : root }, defaultDenBaseUrl: "https://example.test", defaultRequireSignin: false, forceRequireSignin: false };
    await createWorkspaceStore(options).setSelectedWorkspace("ws_new");
    const reloaded = await createWorkspaceStore(options).readWorkspaceState();
    assert.equal(reloaded.selectedId, "ws_new");
    assert.deepEqual(reloaded.workspaces.map(item => item.id), ["ws_new", "ws_old"]);
    assert.equal(JSON.parse(await readFile(metadata, "utf8")).project.fields[0].value, "42");
  } finally {
    if (previous === undefined) delete process.env.LEGALWORK_SERVER_CONFIG;
    else process.env.LEGALWORK_SERVER_CONFIG = previous;
  }
});

test("reconnect host persistence preserves same ID and selection and can roll back", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reconnect-store-")));
  const store = createTestStore(root, path.join(root, "userData"));
  const a = path.join(root, "A"), b = path.join(root, "B");
  await mkdir(a);
  const initial = await store.createWorkspace({ folderPath: a, registerExisting: true, appFiles: "outside", name: "Matter" });
  const old = initial.workspaces[0];
  const { rename } = await import("node:fs/promises"); await rename(a, b);
  const rollback = await store.reconnectHostWorkspace({ ...old, path: b }, old);
  const restarted = createTestStore(root, path.join(root, "userData"));
  assert.equal((await restarted.readWorkspaceState()).workspaces[0].path, b);
  assert.equal((await restarted.readWorkspaceState()).selectedId, old.id);
  await rollback(); assert.equal((await store.readWorkspaceState()).workspaces[0].path, a);
  assert.equal((await store.readWorkspaceState()).selectedId, initial.selectedId);
});

test("registering freed old path after reconnect does not overwrite moved project's ID", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reconnect-reuse-")));
  const store = createTestStore(root, path.join(root, "userData"));
  const a = path.join(root, "A"), b = path.join(root, "B"); await mkdir(a);
  const initial = await store.createWorkspace({ folderPath: a, registerExisting: true, appFiles: "outside", name: "Original" });
  const old = initial.workspaces[0]; const { rename } = await import("node:fs/promises"); await rename(a, b);
  await store.reconnectHostWorkspace({ ...old, path: b, previousPaths: [a], previousSessionIds: ["old-chat"] }, old);
  await mkdir(a); const next = await store.createWorkspace({ folderPath: a, registerExisting: true, appFiles: "outside", name: "Unrelated" });
  assert.notEqual(next.selectedId, old.id); assert.equal(next.workspaces.find(entry => entry.id === old.id).path, b);
  assert.deepEqual(next.workspaces.find(entry => entry.id === old.id).previousSessionIds, ["old-chat"]);
  assert.equal(next.workspaces.length, 2);
  const { externalWorkspaceAppFilesRoot } = await import("./runtime.mjs");
  const moved = next.workspaces.find(entry => entry.id === old.id);
  const unrelated = next.workspaces.find(entry => entry.id === next.selectedId);
  assert.notEqual(externalWorkspaceAppFilesRoot(path.join(root, "server.json"), a), externalWorkspaceAppFilesRoot(path.join(root, "server.json"), unrelated.path, unrelated.appFilesStorageKey));
  assert.equal(moved.previousPaths[0], a);
});

test("rollback of failed reconnect preserves a concurrent desktop selection", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reconnect-rollback-selection-")));
  const store = createTestStore(root, path.join(root, "userData"));
  const a = path.join(root, "A"), b = path.join(root, "B"), other = path.join(root, "other"); await mkdir(a); await mkdir(other);
  const original = await store.createWorkspace({ folderPath: a, registerExisting: true });
  const old = original.workspaces[0]; const { rename } = await import("node:fs/promises"); await rename(a, b);
  const rollback = await store.reconnectHostWorkspace({ ...old, path: b }, old);
  const selected = await store.createWorkspace({ folderPath: other, registerExisting: true });
  await rollback(); const restored = await store.readWorkspaceState();
  assert.equal(restored.selectedId, selected.selectedId); assert.equal(restored.workspaces.length, 2);
  assert.equal(restored.workspaces.find(entry => entry.id === old.id).path, a);
});

test("registration allocates from queued current state when recovery commits during bootstrap", async () => {
  const { renameSync, mkdirSync, existsSync } = await import("node:fs");
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reconnect-interleave-")));
  const a = path.join(root,"A"), b = path.join(root,"B"); await mkdir(a);
  let armed = false; let recovery; let original;
  const store = createWorkspaceStore({
    app: { getPath: name => {
      // This existing host dependency marks the bootstrap write immediately
      // before registration's final queued mutation. No sleeps or fake state.
      // LAWOSS: od v0.2.9 sa čítanie stavu radí do fronty, takže zásobník volaní
      // už neobsahuje writeWorkspaceLegalworkConfig; bootstrap spozná vytvorený .opencode.
      if (armed && existsSync(path.join(a, ".opencode"))) {
        armed = false; renameSync(a,b); mkdirSync(a);
        recovery = store.reconnectHostWorkspace({ ...original, path:b, previousPaths:[a] }, original);
      }
      return name === "userData" ? path.join(root,"userData") : root;
    } }, defaultDenBaseUrl:"https://example.test", defaultRequireSignin:false, forceRequireSignin:false,
  });
  const initial = await store.createWorkspace({ folderPath:a,registerExisting:true,name:"Original" }); original=initial.workspaces[0];
  armed=true; const registered=await store.createWorkspace({folderPath:a,name:"Unrelated"}); await recovery;
  assert.equal(armed,false,"the intended filesystem interleaving must occur");
  const state=await store.readWorkspaceState();
  assert.equal(state.workspaces.find(entry=>entry.id===original.id)?.path,b);
  assert.notEqual(registered.selectedId,original.id);
  assert.equal(state.workspaces.length,2);
  assert.ok(state.workspaces.find(entry=>entry.path===a)?.appFilesStorageKey);
});

async function isolatedStore(t) {
  const root = await mkdtemp(path.join(tmpdir(), "legalwork-registry-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userData = path.join(root, "userData");
  await mkdir(userData);
  const options = { app: { getPath: name => name === "userData" ? userData : root }, defaultDenBaseUrl: "https://example.test", defaultRequireSignin: false, forceRequireSignin: false };
  const store = createWorkspaceStore(options);
  await store.writeWorkspaceState({ selectedId: "", workspaces: [] });
  return { root, userData, options, store };
}

test("ordinary registry reads skip folder I/O but still reconcile a later mixed server config", async t => {
  const { root, store } = await isolatedStore(t);
  const configPath = path.join(root, "server.json");
  const previous = process.env.LEGALWORK_SERVER_CONFIG;
  process.env.LEGALWORK_SERVER_CONFIG = configPath;
  t.after(() => {
    if (previous === undefined) delete process.env.LEGALWORK_SERVER_CONFIG;
    else process.env.LEGALWORK_SERVER_CONFIG = previous;
  });

  const folder = await realpath(root);
  const client = { id: "ws_one", path: path.join(folder, "client"), workspaceType: "local" };
  const missing = { id: "ws_two", path: path.join(folder, "offline"), workspaceType: "local" };
  const moved = { ...client, path: path.join(folder, "moved"), contentPath: client.path };
  await mkdir(client.path);
  await mkdir(moved.path);
  await store.writeWorkspaceState({ selectedId: client.id, workspaces: [client, missing] });
  const save = workspaces => writeFile(configPath, JSON.stringify({ workspaces }));
  await save([client, missing, { ...moved, workspaceType: "remote" }]);

  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const realpaths = t.mock.method(fs, "realpath");
  const stats = t.mock.method(fs, "stat");
  syncBuiltinESMExports();
  assert.deepEqual((await store.readWorkspaceState()).workspaces, [client, missing]);
  assert.equal(realpaths.mock.callCount(), 0);
  assert.equal(stats.mock.callCount(), 0);

  // A non-migrated row with the same ID must still win when it comes first.
  await save([client, moved, missing]);
  assert.deepEqual((await store.readWorkspaceState()).workspaces, [client, missing]);
  await save([moved, { ...missing, contentPath: client.path }]);
  const [updated, unchanged] = (await store.readWorkspaceState()).workspaces;
  assert.ok(realpaths.mock.callCount() > 0);
  assert.ok(stats.mock.callCount() > 0);
  assert.equal(updated.path, moved.path);
  assert.equal(updated.contentPath, client.path);
  assert.deepEqual(unchanged, missing);
});

test("removing the last project survives reads and restart without token-store recovery", async t => {
  const { root, userData, store, options } = await isolatedStore(t);
  const folderPath = path.join(root, "project");
  const created = await store.createWorkspace({ folderPath });
  await writeFile(path.join(userData, "legalwork-server-tokens.json"), JSON.stringify({ version: 1, workspaces: { [folderPath]: { updatedAt: 1 } } }));
  await store.forgetWorkspace(created.selectedId);
  assert.deepEqual((await store.readWorkspaceState()).workspaces, []);
  assert.deepEqual((await createWorkspaceStore(options).readWorkspaceState()).workspaces, []);
  // Reopening the folder explicitly remains possible.
  assert.equal((await store.createWorkspace({ folderPath })).workspaces.length, 1);
});

test("concurrent window mutations cannot resurrect a forgotten project or lose a rename", async t => {
  const { root, store } = await isolatedStore(t);
  const first = await store.createWorkspace({ folderPath: path.join(root, "one") });
  const second = await store.createWorkspace({ folderPath: path.join(root, "two") });
  await Promise.all([
    store.setSelectedWorkspace(second.selectedId),
    store.forgetWorkspace(first.selectedId),
    store.updateWorkspaceDisplayName({ workspaceId: second.selectedId, displayName: "Renamed" }),
    store.readWorkspaceState(),
  ]);
  const final = await store.readWorkspaceState();
  assert.deepEqual(final.workspaces.map(item => item.id), [second.selectedId]);
  assert.equal(final.workspaces[0].displayName, "Renamed");
});

test("workspaceImportConfig registers with host token and selects activeId from POST /workspaces/local", async () => {
  const calls = [];
  const forgotten = [];
  const selected = [];
  const result = await importWorkspaceConfigToServer({
    input: { archivePath: "/tmp/archive.legalwork", targetDir: "/tmp/imported-client" },
    workspaceStore: {
      importConfig: async () => ({
        selectedId: "ws_local_old",
        workspaces: [{ id: "ws_local_old", path: "/tmp/imported-client", name: "Imported Client", preset: "starter" }],
      }),
      forgetWorkspace: async (id) => { forgotten.push(id); },
      setSelectedWorkspace: async (id) => { selected.push(id); return { selectedId: id }; },
    },
    server: {
      baseUrl: "http://127.0.0.1:41234/",
      clientToken: "client-token",
      ownerToken: "owner-token",
      hostToken: "host-token",
    },
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({
        activeId: "ws_server_active",
        workspaces: [{ id: "ws_server_active", path: "/tmp/imported-client" }],
        persisted: true,
      }), { status: 201, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:41234/workspaces/local");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer owner-token");
  assert.equal(calls[0].init.headers["X-LegalWork-Host-Token"], "host-token");
  assert.deepEqual(forgotten, ["ws_local_old"]);
  assert.deepEqual(selected, ["ws_server_active"]);
  assert.deepEqual(result, { selectedId: "ws_server_active" });
});

test("workspaceCreate IPC handler delegates to workspaceStore.createWorkspace without calling non-existent POST /workspaces", async () => {
  const mainSource = await readFile(new URL("./main.mjs", import.meta.url), "utf8");
  const match = mainSource.match(/"workspaceCreate"\s*:\s*async\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(match, "workspaceCreate IPC handler should exist in apps/desktop/electron/main.mjs");
  assert.match(match[1], /workspaceStore\.createWorkspace\(/);
  assert.doesNotMatch(match[1], /\/workspaces\b/);
});

test("an archive import survives a restart and switching back to the original client without duplicates", async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "lawoss-import-restart-")));
  const userData = path.join(root, "profile"), serverConfig = path.join(root, "server.json");
  const original = path.join(root, "original"), targetDir = path.join(root, "target");
  const archivePath = path.join(root, "config.zip");
  const previous = process.env.LEGALWORK_SERVER_CONFIG;
  t.after(async () => {
    if (previous === undefined) delete process.env.LEGALWORK_SERVER_CONFIG;
    else process.env.LEGALWORK_SERVER_CONFIG = previous;
    await rm(root, { recursive: true, force: true });
  });
  process.env.LEGALWORK_SERVER_CONFIG = serverConfig;
  await mkdir(path.join(original, ".opencode"), { recursive: true });
  await writeFile(path.join(original, ".opencode", "legalwork.json"), JSON.stringify({ workspace: { name: "Original" } }));
  const store = createTestStore(root, userData);
  const initial = await store.createWorkspace({ folderPath: original, name: "Original", registerExisting: true });
  await store.exportConfig({ workspaceId: initial.selectedId, outputPath: archivePath });
  await importWorkspaceConfigToServer({
    input: { archivePath, targetDir, name: "Imported" },
    workspaceStore: store,
    server: { baseUrl: "http://localhost", hostToken: "fixture" },
    fetchImpl: async (url, init) => {
      assert.equal(url, "http://localhost/workspaces/local");
      assert.equal(init.headers["X-LegalWork-Host-Token"], "fixture");
      assert.equal(JSON.parse(init.body).folderPath, targetDir);
      const workspaces = [{ id: "ws_imported", path: targetDir, name: "Imported" }];
      await writeFile(serverConfig, JSON.stringify({ workspaces }));
      return Response.json({ activeId: "ws_imported", workspaces, persisted: true }, { status: 201 });
    },
  });
  assert.equal((await store.readWorkspaceState()).selectedId, "ws_imported");
  const reopened = createTestStore(root, userData);
  assert.equal((await reopened.readWorkspaceState()).selectedId, "ws_imported");
  await reopened.setSelectedWorkspace(initial.selectedId);
  const state = await createTestStore(root, userData).readWorkspaceState();
  assert.equal(state.selectedId, initial.selectedId);
  assert.deepEqual(state.workspaces.map(entry => entry.path).sort(), [original, targetDir].sort());
  assert.equal(state.workspaces.find(entry => entry.path === targetDir)?.id, "ws_imported");
});
