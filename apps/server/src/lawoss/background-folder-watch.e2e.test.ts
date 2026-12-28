import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as folderWatch from "../folder-change-watch.js";
import { startServer } from "../server.js";
import type { ServerConfig } from "../types.js";

test("only visible Files requests register watches during sidebar and OKF scans across ten roots", async () => {
  // Exercise the real renderer and HTTP client without pulling the app into the server tsconfig.
  const app = "../../../app/src";
  const { createLegalworkServerClient } = await import(`${app}/app/lib/legalwork-server.ts`);
  const { readRootCards } = await import(`${app}/lawoss/lite/client-row-data.ts`);
  const { readWorkspaceMemory } = await import(`${app}/lawoss/okf/read-model.ts`);
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-background-watch-")));
  // Count every registration attempt, including refreshes of an existing watch.
  const watch = spyOn(folderWatch, "watchListedFolder").mockImplementation(() => {});
  const registrations = () => watch.mock.calls.map(([path]) => path);
  try {
    const config: ServerConfig = {
      host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture-host", configPath: join(root, "server.json"),
      approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: ["*"], workspaces: [], authorizedRoots: [],
      readOnly: true, engineProjectsOnDemand: true, startedAt: Date.now(),
      tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
    };
    for (let i = 0; i < 10; i++) {
      const id = `client-${i}`, path = join(root, id);
      await mkdir(join(path, "Spisy", "Case"), { recursive: true });
      await writeFile(join(path, "client.md"), `---\ntitle: ${id}\n---\n`);
      config.workspaces.push({ id, name: id, path, preset: "starter", workspaceType: "local" });
      config.authorizedRoots.push(path);
    }
    const server = await startServer(config);
    try {
      const client = createLegalworkServerClient({ baseUrl: `http://127.0.0.1:${server.port}`, token: config.token });
      await client.listWorkspaceDirectory("client-0", "");
      await client.listWorkspaceDirectory("client-0", "Spisy");
      const visible = [join(root, "client-0"), join(root, "client-0", "Spisy")];
      expect(registrations()).toEqual(visible);
      const cards = await readRootCards(client, config.workspaces);
      for (const { id } of config.workspaces) expect(cards.get(id)).toEqual({ card: true, title: id });
      expect(registrations()).toEqual(visible);
      const overview = await readWorkspaceMemory(client, "client-1", "2026-09-12");
      expect(overview.matters).toContainEqual(expect.objectContaining({ path: "Spisy/Case" }));
      expect(registrations()).toEqual(visible);
      await client.listWorkspaceDirectory("client-1", "");
      expect(registrations()).toEqual([...visible, join(root, "client-1")]);
    } finally {
      await server.stop();
    }
  } finally {
    watch.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
