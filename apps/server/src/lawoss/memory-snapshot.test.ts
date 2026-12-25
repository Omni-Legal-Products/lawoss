// LAWOSS (21. 12. 2026): výpisy a súbory pamäte jedného klienta jednou odpoveďou (`memory-snapshot.ts`).
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ServerConfig } from "../types.js";
import type { RequestContext, Route } from "../routes/registry.js";
import { readMemorySnapshot, registerMemorySnapshotRoute } from "./memory-snapshot.js";

const cleanups: string[] = [];
afterEach(async () => { for (const root of cleanups.splice(0)) await rm(root, { recursive: true, force: true }); });

async function client(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lawoss-snapshot-"));
  cleanups.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}
const SYN = {
  "client.md": "klient", "zmluva.pdf": "pdf", ".hidden/x.md": "x", "node_modules/a/matter.md": "x",
  "Spisy/M001/matter.md": "prípad", "Spisy/M001/_STATUS.md": "stav", "Spisy/M001/poznamka.md": "poznámka", "Spisy/M001/memory/M-001.md": "záznam", "Spisy/M001/memory/x.txt": "x",
};
const paths = (snapshot: { files: { path: string }[] }) => snapshot.files.map((file) => file.path).sort();

test("pošle výpisy a len karty, stav a záznamy pamäte; nezmenený súbor druhýkrát neposiela", async () => {
  const root = await client(SYN), first = await readMemorySnapshot(root);
  expect(Object.keys(first.lists).sort()).toEqual(["", "Spisy", "Spisy/M001", "Spisy/M001/memory"]);
  expect(first.lists[""]?.map((entry) => entry.name)).toEqual([".hidden", "Spisy", "client.md", "node_modules", "zmluva.pdf"]);
  expect(paths(first)).toEqual(["Spisy/M001/_STATUS.md", "Spisy/M001/matter.md", "Spisy/M001/memory/M-001.md", "client.md"]);
  const known = Object.fromEntries(first.files.map((file) => [file.path, [file.bytes, file.updatedAt] as const]));
  await writeFile(join(root, "Spisy/M001/memory/M-001.md"), "záznam zmenený");
  const second = await readMemorySnapshot(root, known);
  expect(second.files.map((file) => file.content)).toEqual(["záznam zmenený"]);
  expect(second.files[0]?.updatedAt).toBe((await stat(join(root, "Spisy/M001/memory/M-001.md"))).mtimeMs);
});

test("reserved memory files stay listed without consuming the content budget", async () => {
  for (const name of ["index.md", "INDEX.md", "log.md"]) {
    const root = await client({ [`memory/${name}`]: "x", "memory/z-001.md": "y", "PRACOVNY-PROFIL.md": "profile" });
    const full = await readMemorySnapshot(root);
    expect(full.lists.memory?.map((entry) => entry.name)).toEqual([name, "z-001.md"]);
    expect(paths(full)).toEqual(["PRACOVNY-PROFIL.md", "memory/z-001.md"]);
    const small = await readMemorySnapshot(root, {}, { limits: { bytes: 1 } });
    expect(paths(small)).toEqual(["memory/z-001.md"]);
  }
});

test("priečinok s odkazom sa vynechá celý a priečinok iného klienta sa neukáže", async () => {
  const other = await client({ "memory/T-001.md": "cudzie" });
  const root = await client({ ...SYN, "Spisy/M002/matter.md": "druhý", "Vnoreny/client.md": "iný klient" });
  await symlink(join(other, "memory"), join(root, "Spisy/M002/memory"));
  const snapshot = await readMemorySnapshot(root, {}, { foreign: async (path) => path.endsWith("Vnoreny") });
  expect(snapshot.lists["Spisy/M002"]).toBeUndefined();
  expect(snapshot.lists[""]?.some((entry) => entry.name === "Vnoreny")).toBe(false);
  expect(JSON.stringify(snapshot)).not.toContain("cudzie");
  expect(paths(snapshot).some((path) => path.startsWith("Vnoreny") || path.startsWith("Spisy/M002"))).toBe(false);
});

test("stropy: vrchné úrovne ostanú, zvyšok prečítajú bežné trasy; zrušené čítanie skončí", async () => {
  const root = await client(SYN);
  expect(Object.keys((await readMemorySnapshot(root, {}, { limits: { directories: 2 } })).lists)).toEqual(["", "Spisy"]);
  expect(paths(await readMemorySnapshot(root, {}, { limits: { bytes: 7 } }))).toEqual(["client.md"]);
  await expect(readMemorySnapshot(root, {}, { signal: AbortSignal.abort() })).rejects.toThrow();
});

test("trasa: prezerajúci nesmie, chybné telo sa odmietne", async () => {
  const root = await client(SYN), routes: Route[] = [];
  let body: Record<string, unknown> = {};
  const config = { workspaces: [] } as unknown as ServerConfig; // trasa z neho nič nečíta, len ho podá `resolveWorkspace`
  registerMemorySnapshotRoute(routes, { config, resolveWorkspace: async (_config, id) => ({ id, name: id, path: root, preset: "starter", workspaceType: "local" }),
    nestedClients: { inside: async () => false }, readBody: async () => body, jsonResponse: (data) => Response.json(data) });
  const call = async (scope?: string) => {
    const route = routes[0];
    if (!route) throw new Error("no route");
    const request = new Request("http://127.0.0.1/workspace/w/lawoss/memory/snapshot", { method: "POST" });
    return await route.handler({ request, url: new URL(request.url), params: { id: "w" }, actor: { type: "remote", scope } } as unknown as RequestContext);
  };
  await expect(call()).rejects.toMatchObject({ status: 403 });
  await expect(call("viewer")).rejects.toMatchObject({ status: 403 });
  expect((await call("collaborator")).status).toBe(200);
  body = { known: { "client.md": "x" } };
  await expect(call("collaborator")).rejects.toMatchObject({ status: 400 });
});
