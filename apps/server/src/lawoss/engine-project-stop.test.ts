import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeStorageDir } from "../runtime-opencode-config-store.js";
import type { ServerConfig } from "../types.js";
import { createEngineProjectStopRefresh, ENGINE_PROJECT_STOP_ENV, engineProjectStopEnv, engineProjectStopRoots, engineProjectStopsStale } from "./engine-project-stop.js";
import { officeProfilePath } from "./linked-folders.js";

const roots: string[] = [];
const prior = process.env.LEGALWORK_DATA_DIR;
afterEach(async () => {
  if (prior === undefined) delete process.env.LEGALWORK_DATA_DIR; else process.env.LEGALWORK_DATA_DIR = prior;
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

const workspace = (id: string, path: string, preset = "starter"): ServerConfig["workspaces"][number] => ({ id, name: id, path, preset, workspaceType: "local" });
function serverConfig(root: string, workspaces: ServerConfig["workspaces"]): ServerConfig {
  return {
    host: "127.0.0.1", port: 0, configPath: join(root, "server", "server.json"), token: "owt_project_stop", hostToken: "owt_project_stop_host",
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: ["*"], workspaces, authorizedRoots: workspaces.map((item) => item.path),
    readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
}

test("#530: korene prechodu enginu sú miestne priestory, koreň praxe a pracovný priečinok enginu, v zápise aj ako skutočná cesta", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-project-stop-")));
  roots.push(root);
  process.env.LEGALWORK_DATA_DIR = join(root, "data");
  const practice = join(root, "prax"), client = join(practice, "Klienti", "Alfa"), outside = join(root, "Inde", "Beta");
  const link = join(root, "odkaz-beta"), engineHome = join(root, "engine-home");
  await Promise.all([mkdir(join(practice, "Office"), { recursive: true }), mkdir(client, { recursive: true }), mkdir(outside, { recursive: true }), mkdir(engineHome)]);
  await symlink(outside, link);
  const config = serverConfig(root, [workspace("ws_alfa", client), workspace("ws_beta", link), workspace("ws_wiki", join(root, "wiki"), "wiki"),
    workspace("ws_bez_cesty", "")]);

  // Without an office profile: workspaces and the engine's working folder only.
  expect(await engineProjectStopRoots(config, engineHome)).toEqual([client, link, outside, join(root, "wiki"), engineHome]);

  await mkdir(join(runtimeStorageDir(config), "lawoss-onboarding"), { recursive: true });
  await writeFile(officeProfilePath(config), JSON.stringify({ officeRoot: join(practice, "Office"), jurisdiction: "sk" }));
  const stops = await engineProjectStopRoots(config, engineHome);
  // The practice root (not its Office folder) bounds clients founded after the engine started.
  expect(stops).toContain(practice);
  expect(stops).not.toContain(join(practice, "Office"));
  expect(JSON.parse((await engineProjectStopEnv(config, engineHome))[ENGINE_PROJECT_STOP_ENV]!)).toEqual(stops);
});

test("prax a klienti pripojení po štarte enginu: korene sú neaktuálne, klient v praxi ani odobratý klient ich už nemení", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-project-stop-stale-")));
  roots.push(root);
  process.env.LEGALWORK_DATA_DIR = join(root, "data");
  const home = join(root, "domov"), practice = join(root, "prax"), client = join(practice, "Klienti", "Alfa"), later = join(practice, "Klienti", "Beta"), sibling = join(root, "prax-dva");
  await Promise.all([home, join(practice, "Office"), client, later, sibling].map((path) => mkdir(path, { recursive: true })));
  const config = serverConfig(root, [workspace("ws_domov", home)]);
  expect(await engineProjectStopsStale(config)).toBe(false); // engine ešte nebeží
  await engineProjectStopEnv(config, home);
  expect(await engineProjectStopsStale(config)).toBe(false);

  // Sprievodca: profil kancelárie a prvý klient až po štarte enginu.
  await mkdir(join(runtimeStorageDir(config), "lawoss-onboarding"), { recursive: true });
  await writeFile(officeProfilePath(config), JSON.stringify({ officeRoot: join(practice, "Office"), jurisdiction: "sk" }));
  config.workspaces.push(workspace("ws_alfa", client));
  expect(await engineProjectStopsStale(config)).toBe(true);
  await engineProjectStopEnv(config, home); // nový engine
  expect(await engineProjectStopsStale(config)).toBe(false);

  config.workspaces.push(workspace("ws_beta", later));
  expect(await engineProjectStopsStale(config)).toBe(false);
  config.workspaces.splice(1, 1);
  expect(await engineProjectStopsStale(config)).toBe(false);
  config.workspaces.push(workspace("ws_dva", sibling));
  expect(await engineProjectStopsStale(config)).toBe(true);
});

test("zhodné korene sa pri každej kontrole prečítajú v jednom prechode", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-project-stop-many-")));
  roots.push(root);
  process.env.LEGALWORK_DATA_DIR = join(root, "data");
  const config = serverConfig(root, Array.from({ length: 64 }, (_, i) => workspace(`ws_${i}`, join(root, `C${i}`))));
  const applied = await engineProjectStopRoots(config);
  let reads = 0;
  config.managedEngineProjectStops = new Proxy(applied, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  expect(await engineProjectStopsStale(config)).toBe(false);
  expect(reads).toBeLessThanOrEqual(applied.length);
  applied.pop();
  expect(await engineProjectStopsStale(config)).toBe(true);
});

test("nezmenený názov odkazu nezakryje presmerovanie mimo pôvodného koreňa", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-project-stop-link-")));
  roots.push(root);
  process.env.LEGALWORK_DATA_DIR = join(root, "data");
  const link = join(root, "odkaz"), first = join(root, "Alfa"), next = join(root, "Alfa-nova");
  await mkdir(first);
  await mkdir(next);
  const kind = process.platform === "win32" ? "junction" : "dir";
  await symlink(first, link, kind);
  const config = serverConfig(root, [workspace("ws_link", link), workspace("ws_other", first)]);
  await engineProjectStopEnv(config);
  expect(await engineProjectStopsStale(config)).toBe(false);
  await rm(link);
  await symlink(next, link, kind);
  expect(await engineProjectStopsStale(config)).toBe(true);
  await engineProjectStopEnv(config);
  expect(await engineProjectStopsStale(config)).toBe(false);
});

test("výmena enginu sa skúša, kým engine pracuje, a po úspechu či zatvorení skončí", async () => {
  let stale = true, busy = 2, replaced = 0;
  const refresh = createEngineProjectStopRefresh({ settleMs: 1, retryMs: 1, stale: async () => stale,
    replace: async () => { if (busy-- > 0) return false; replaced++; stale = false; return true; } });
  refresh.request(); refresh.request();
  for (let i = 0; i < 200 && !replaced; i++) await Bun.sleep(5);
  expect(replaced).toBe(1);
  refresh.request();
  await Bun.sleep(20);
  expect(replaced).toBe(1);
  stale = true;
  refresh.request();
  await refresh.close();
  refresh.request();
  await Bun.sleep(20);
  expect(replaced).toBe(1);
});
