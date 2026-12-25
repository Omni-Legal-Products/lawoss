import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { resolveServerConfig } from "./config.js";

const original = process.env.LEGALWORK_WORKSPACES;
const roots: string[] = [];

afterEach(async () => {
  if (original === undefined) delete process.env.LEGALWORK_WORKSPACES;
  else process.env.LEGALWORK_WORKSPACES = original;
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture(workspaces: unknown[]) {
  const root = await mkdtemp(join(tmpdir(), "server-workspaces-"));
  roots.push(root);
  const configPath = join(root, "server.json");
  await writeFile(configPath, JSON.stringify({ workspaces }));
  return { root, load: (paths: string[]) => resolveServerConfig({ configPath, workspaces: paths }) };
}

test("explicit paths preserve first match across current and former names, order and duplicates", async () => {
  const { root, load } = await fixture([
    { id: "moved", path: "current", previousPath: "former", appFilesStorageKey: "kept" },
    { id: "shadowed", path: "former" },
    { id: "third", path: "third", previousPath: "current" },
    { id: "retired", path: "retired", workspaceType: "remote" },
    { id: "later", path: "retired" },
  ]);
  const third = join(root, "third");
  process.env.LEGALWORK_WORKSPACES = JSON.stringify([third, join(root, "former")]);
  const result = await load([relative(process.cwd(), third), join(root, "former"), join(root, "retired"),
    join(root, "current"), third, join(root, "missing")]);
  expect(result.workspaces.map(w => w.id).slice(0, 4)).toEqual(["third", "moved", "moved", "third"]);
  expect(result.workspaces[1].appFilesStorageKey).toBe("kept");
  expect(result.workspaceWarnings).toHaveLength(1);
  expect(result.authorizedRoots).toEqual([third, join(root, "current"), join(root, "current"), third, join(root, "missing")]);
  expect((await load([])).workspaces.map(w => w.id)).toEqual(["third", "moved"]);
  delete process.env.LEGALWORK_WORKSPACES;
  expect((await load([])).workspaces.map(w => w.id)).toEqual(["moved", "shadowed", "third", "later"]);
});

test("matching stops before unused malformed rows, but a needed invalid path still fails", async () => {
  const { root, load } = await fixture([{ id: "first", path: "known" }, { path: 42 }]);
  const known = join(root, "known");
  expect((await load([known, known])).workspaces.map(w => w.id)).toEqual(["first", "first"]);
  await expect(load([known, join(root, "missing")])).rejects.toThrow();
});
