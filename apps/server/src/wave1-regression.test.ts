import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";

import { withoutServerCredentials } from "./lawoss/engine-credentials.js";
import { preparePluginImport, currentPluginImportTarget } from "./plugin-import-checks.js";
import { resolvePluginImports } from "./plugin-imports.js";
import { createManagedOpencodeServer } from "./managed-opencode.js";
import { verifiedTestEngine } from "./opencode-candidate.test-support.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

test("withoutServerCredentials strips extended server credentials case-insensitively and preserves agent tickets", () => {
  const filtered = withoutServerCredentials({
    LEGALWORK_TOKEN: "a",
    legalwork_encryption_key: "b",
    LEGALWORK_WORD_ADDIN_KEY: "c",
    legalwork_opencode_password: "d",
    LEGALWORK_GITHUB_TOKEN: "e",
    LEGALWORK_OPENAI_IMAGE_API_KEY: "f",
    LEGALWORK_WIKI_AGENT_TICKET: "keep-ticket",
    LEGALWORK_CONNECTOR_TOKEN: "keep-connector",
    PATH: "/usr/bin",
  });
  expect(filtered).toEqual({
    LEGALWORK_WIKI_AGENT_TICKET: "keep-ticket",
    LEGALWORK_CONNECTOR_TOKEN: "keep-connector",
    PATH: "/usr/bin",
  });
});

test("preparePluginImport accepts probe.auth=credentials as setup instead of blocking unknown_authentication", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lw-cred-plugin-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response("Unauthorized", { status: 401 });
    },
  });
  cleanups.push(() => server.stop(true));

  const archive = zipSync({
    ".claude-plugin/plugin.json": strToU8(JSON.stringify({ name: "cred-plugin", version: "1.0.0" })),
    ".mcp.json": strToU8(JSON.stringify({ mcpServers: { credsrv: { url: `http://127.0.0.1:${server.port}/mcp` } } })),
    "skills/helper/SKILL.md": strToU8("---\nname: helper\ndescription: Helper skill\n---\nBody\n"),
  });

  const plans = await resolvePluginImports(
    { scope: "global", detectFormat: true, source: { provider: "claude", zipBase64: Buffer.from(archive).toString("base64"), filename: "cred.zip" } },
    dir,
  );
  expect(plans).toHaveLength(1);
  const prepared = await preparePluginImport(plans[0]!, { workspace: dir, scope: "global", current: {} });
  expect(prepared.preview.connectors?.[0]?.status).toBe("setup");
  expect(prepared.preview.connectors?.[0]?.code).toBe("credentials");
  expect(prepared.preview.readiness).toBe("setup");
});

test("createManagedOpencodeServer does not stall when child emits >128KB on stdout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "managed-opencode-stdout-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const { bin, candidateBuild } = await verifiedTestEngine(dir, (version) => `#!${process.execPath}
const http = require("node:http");
const portArg = process.argv.indexOf("--port");
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 4096;
const srv = http.createServer((req, res) => {
  if (req.url === "/api/burst") {
    process.stdout.write("y".repeat(256 * 1024) + "\\n", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  if (req.url === "/api/info") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ version: ${JSON.stringify(version)}, pid: process.pid }));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ status: "completed" }));
});
srv.listen(port, "127.0.0.1", () => {
  process.stdout.write("server listening on http://127.0.0.1:" + srv.address().port + "\\n");
});
process.on("SIGTERM", () => srv.close(() => process.exit(0)));
`);
  chmodSync(bin, 0o755);
  const server = await createManagedOpencodeServer({ bin, candidateBuild, cwd: dir, timeoutMs: 10_000 });
  try {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const auth = `Basic ${Buffer.from(`${server.username}:${server.password}`).toString("base64")}`;
    const burst = await fetch(`${server.url}/api/burst`, { headers: { Authorization: auth } });
    expect(burst.status).toBe(200);
    const info = await fetch(`${server.url}/api/info`, { headers: { Authorization: auth } });
    expect(info.status).toBe(200);
  } finally {
    await server.close();
  }
}, 20_000);

test("plugin-imports on appFiles=outside writes nothing in workspace.path and re-install succeeds without 409", async () => {
  const root = await mkdtemp(join(tmpdir(), "lw-outside-plugins-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const wsDir = join(root, "case-dir");
  const appFilesDir = join(root, "app-files");
  await mkdir(wsDir, { recursive: true });
  await mkdir(appFilesDir, { recursive: true });
  const prevOutside = process.env.LAWOSS_OUTSIDE_CONFIG_DIR;
  process.env.LAWOSS_OUTSIDE_CONFIG_DIR = appFilesDir;
  cleanups.push(() => {
    if (prevOutside === undefined) delete process.env.LAWOSS_OUTSIDE_CONFIG_DIR;
    else process.env.LAWOSS_OUTSIDE_CONFIG_DIR = prevOutside;
  });

  const mcpServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (request.method === "POST") {
        return Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: { protocolVersion: "2025-03-26", serverInfo: { name: "test-mcp", version: "1.0.0" } },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  cleanups.push(() => mcpServer.stop(true));

  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "client-tok",
    hostToken: "host-tok",
    workspaces: [{
      id: "ws-outside",
      name: "Case",
      path: wsDir,
      preset: "starter",
      workspaceType: "local",
      appFiles: "outside",
    }],
    authorizedRoots: [wsDir, appFilesDir],
    readOnly: false,
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: [],
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const running = await startServer(config);
  cleanups.push(() => running.stop());

  const archive = zipSync({
    ".claude-plugin/plugin.json": strToU8(JSON.stringify({ name: "outside-plug", version: "1.0.0" })),
    ".mcp.json": strToU8(JSON.stringify({ mcpServers: { demo: { url: `http://127.0.0.1:${mcpServer.port}/mcp` } } })),
    "skills/note/SKILL.md": strToU8("---\nname: note\ndescription: Note\n---\nHello\n"),
  });
  const source = { provider: "claude", zipBase64: Buffer.from(archive).toString("base64"), filename: "outside-plug.zip" };
  const headers = { "content-type": "application/json", "x-legalwork-host-token": "host-tok" };

  for (const pass of [1, 2]) {
    const prevRes = await fetch(`http://127.0.0.1:${running.port}/workspace/ws-outside/plugin-imports/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ scope: "project", detectFormat: true, source }),
    });
    expect(prevRes.status).toBe(200);
    const prevJson = (await prevRes.json()) as { items: Array<{ root: string; digest: string; validationId?: string }> };
    const item = prevJson.items[0];
    expect(item?.validationId).toBeTruthy();

    const instRes = await fetch(`http://127.0.0.1:${running.port}/workspace/ws-outside/plugin-imports/install`, {
      method: "POST",
      headers,
      body: JSON.stringify({ scope: "project", detectFormat: true, source, root: item!.root, digest: item!.digest, validationId: item!.validationId }),
    });
    expect(instRes.status, `install pass ${pass}`).toBe(200);
  }
  expect(await readdir(wsDir)).toEqual([]);
  const target = await currentPluginImportTarget(config, "ws-outside", appFilesDir, "project", "claude-plug-outside-plug");
  expect(target.workspace).toBe(appFilesDir);
});

test("abort during prompt/command recovery releases engineMcpBudget so next workspace is not blocked", async () => {
  const prevLimit = process.env.LAWOSS_ENGINE_MCP_INSTANCES;
  process.env.LAWOSS_ENGINE_MCP_INSTANCES = "1";
  cleanups.push(() => {
    if (prevLimit === undefined) delete process.env.LAWOSS_ENGINE_MCP_INSTANCES;
    else process.env.LAWOSS_ENGINE_MCP_INSTANCES = prevLimit;
  });
  const root = await mkdtemp(join(tmpdir(), "lw-mcp-recover-abort-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const wsA = join(root, "a");
  const wsB = join(root, "b");
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });

  const held = Promise.withResolvers<void>();
  const abortedSignal = Promise.withResolvers<void>();
  const engine = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const loc = url.searchParams.get("location[directory]") ?? "";
      if (url.pathname === "/api/session/chat" && request.method === "GET") {
        return Response.json({ data: { id: "chat", projectID: "p", title: "Chat", agent: "legalwork", location: { directory: wsA }, metadata: {}, time: { created: 1, updated: 1 } } });
      }
      if (url.pathname === "/api/session/active") return Response.json({ data: {} });
      if (url.pathname === "/api/mcp") return Response.json({ location: { directory: loc || wsA }, data: [{ name: "notes", status: { status: "failed" } }] });
      if (url.pathname === "/api/config") return Response.json([{ type: "document", info: { mcp: { servers: { notes: { type: "remote", url: "https://connector.invalid/mcp", disabled: false } } } } }]);
      if (url.pathname.includes("/prompt")) {
        abortedSignal.resolve();
        await held.promise;
        return Response.json({ ok: true });
      }
      if (url.pathname === "/api/debug/location" && request.method === "DELETE") return new Response(null, { status: 204 });
      if (url.pathname === "/api/session") return Response.json({ data: [] });
      return Response.json({});
    },
  });
  cleanups.push(() => { held.resolve(); return engine.stop(true); });

  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "client-tok",
    hostToken: "host-tok",
    workspaces: [
      { id: "ws-a", name: "A", path: wsA, preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${engine.port}` },
      { id: "ws-b", name: "B", path: wsB, preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${engine.port}` },
    ],
    authorizedRoots: [wsA, wsB],
    readOnly: false,
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: [],
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const running = await startServer(config);
  cleanups.push(() => running.stop());

  const controller = new AbortController();
  const promptReq = fetch(`http://127.0.0.1:${running.port}/workspace/ws-a/opencode/api/session/chat/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: "Bearer client-tok" },
    body: JSON.stringify({ text: "hi" }),
    signal: controller.signal,
  }).catch(() => null);
  await abortedSignal.promise;
  controller.abort();
  await promptReq;

  const listB = await fetch(`http://127.0.0.1:${running.port}/workspace/ws-b/opencode/api/session`, {
    headers: { Authorization: "Bearer client-tok" },
  });
  expect(listB.status).toBe(200);
});
