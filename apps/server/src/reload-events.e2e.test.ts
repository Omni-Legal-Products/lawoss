import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import type { ReloadEvent, ServerConfig } from "./types.js";

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function createWorkspaceRoot() {
  const root = await mkdtemp(join(tmpdir(), "legalwork-reload-events-"));
  roots.push(root);
  return root;
}

async function startLegalworkServer(workspaceRoot: string) {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [{ id: "ws_1", name: "Workspace", path: workspaceRoot, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [workspaceRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, token: config.token };
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function readEvents(base: string, token: string): Promise<ReloadEvent[]> {
  const response = await fetch(`${base}/workspace/ws_1/events`, { headers: auth(token) });
  expect(response.status).toBe(200);
  const body = await response.json() as { items: ReloadEvent[] };
  return body.items;
}

async function waitForEvents(base: string, token: string): Promise<ReloadEvent[]> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const items = await readEvents(base, token);
    if (items.length > 0) return items;
    await sleep(100);
  }
  return readEvents(base, token);
}

describe("reload event API", () => {
  test.skipIf(process.platform !== "darwin")("default macOS server reports the exact nested skill edit without native watches", async () => {
    const root = await realpath(await createWorkspaceRoot());
    const skill = join(root, ".opencode", "skills", "synthetic");
    const path = join(skill, "resources", "SKILL.md");
    await mkdir(join(skill, "resources"), { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "Unchanged parent skill\n");
    await writeFile(path, "First revision\n");

    const previous = process.env.LAWOSS_RUST_POLL_RELOAD;
    const nativeWatch = spyOn(fs, "watch").mockImplementation(() => { throw new Error("Unexpected native watch"); });
    try {
      delete process.env.LAWOSS_RUST_POLL_RELOAD;
      const { base, token } = await startLegalworkServer(root);
      const stop = stops.pop();
      try {
        // Workspace bootstrap refreshes the bundled skill baseline before returning.
        const config = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
        expect(config.status).toBe(200);
        await config.json();
        expect(await readEvents(base, token)).toEqual([]);
        await writeFile(path, "Second revision\n");
        const items = await waitForEvents(base, token);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
          reason: "skills", trigger: { type: "skill", name: "synthetic", path },
        });
      } finally { await stop?.(); }
      expect(nativeWatch).not.toHaveBeenCalled();
    } finally {
      nativeWatch.mockRestore();
      if (previous === undefined) delete process.env.LAWOSS_RUST_POLL_RELOAD;
      else process.env.LAWOSS_RUST_POLL_RELOAD = previous;
    }
  });

  test("does not expose internal workspace bootstrap writes as reload events", async () => {
    const root = await createWorkspaceRoot();
    const { base, token } = await startLegalworkServer(root);

    const configResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(configResponse.status).toBe(200);
    await expect(readFile(join(root, "opencode.jsonc"), "utf8")).rejects.toThrow();

    await sleep(1200);
    expect(await readEvents(base, token)).toEqual([]);
  });

  test("does not repeatedly reconcile bundled files during one server lifetime", async () => {
    const root = await createWorkspaceRoot();
    const { base, token } = await startLegalworkServer(root);

    const firstResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(firstResponse.status).toBe(200);

    const stampPath = join(root, ".opencode", ".legalwork-core");
    const commandPath = join(root, ".opencode", "commands", "edit-docx.md");
    // LAWOSS: bootstrap už nekopíruje zabudované súbory do priečinka; kópie zo staršej zostavy nechá tak.
    await expect(readFile(stampPath, "utf8")).rejects.toThrow();
    await mkdir(join(root, ".opencode", "commands"), { recursive: true });
    await writeFile(stampPath, "another-installed-version\n", "utf8");
    await mkdir(join(root, ".opencode", "commands"), { recursive: true });
    await writeFile(commandPath, "OTHER INSTALLED VERSION\n", "utf8");

    const secondResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(secondResponse.status).toBe(200);
    expect(await readFile(stampPath, "utf8")).toBe("another-installed-version\n");
    expect(await readFile(commandPath, "utf8")).toBe("OTHER INSTALLED VERSION\n");
  });

  test("does not expose same-content rewrites as reload events", async () => {
    const root = await createWorkspaceRoot();
    const configPath = join(root, "opencode.jsonc");
    const content = '{ "plugin": ["demo"] }\n';
    await writeFile(configPath, content, "utf8");
    const { base, token } = await startLegalworkServer(root);

    const configResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(configResponse.status).toBe(200);
    await writeFile(configPath, content, "utf8");

    await sleep(1200);
    expect(await readEvents(base, token)).toEqual([]);
  });

  test("exposes runtime config content changes as reload events", async () => {
    const root = await createWorkspaceRoot();
    const configPath = join(root, "opencode.jsonc");
    await writeFile(configPath, '{ "plugin": ["demo"] }\n', "utf8");
    const { base, token } = await startLegalworkServer(root);

    const configResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(configResponse.status).toBe(200);
    await writeFile(configPath, '{ "plugin": ["runtime-change"] }\n', "utf8");

    const items = await waitForEvents(base, token);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ reason: "config", trigger: { name: "opencode.jsonc" } });
  });
});
