// Audit L057-01: po uložení nastavení klienta, ktorého súbory appky sú mimo jeho priečinka (`outside`), musí server obnoviť
// aj plugin `lawoss.outside-config`; inak chat ďalej beží so starými konektormi a povoleniami. Klient `inside` ho nepotrebuje.
// Údaje sú syntetické.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeRuntimeOpencodeConfig } from "../runtime-opencode-config-store.js";
import { startServer } from "../server.js";
import type { ServerConfig } from "../types.js";
import { removeTestDir } from "./test-support/remove-test-dir.js";

test("obnovenie nastavení zavolá aj plugin klienta outside; bez pluginu server povie, že nastavenia neplatia", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-outside-refresh-"))), previous = { ...process.env };
  Object.assign(process.env, { LEGALWORK_DATA_DIR: join(root, "data"), LEGALWORK_RUNTIME_DB: join(root, "runtime.sqlite"), LEGALWORK_ENV_STORE: join(root, "env.json"), LEGALWORK_TOKEN_STORE: join(root, "tokens.json"), XDG_CONFIG_HOME: join(root, "config"), CLAUDE_CONFIG_DIR: join(root, "claude") });
  const outside = join(root, "Vonku"), inside = join(root, "Vnútri");
  await mkdir(outside); await mkdir(inside);
  const refreshed: string[] = [];
  let available = true;
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url), directory = url.searchParams.get("location[directory]");
    if (url.pathname === "/api/config") return Response.json([]);
    const rpc = /^\/api\/rpc\/([^/]+)\/refresh$/.exec(url.pathname)?.[1];
    if (rpc === "legalwork.managed-settings" || (rpc === "lawoss.outside-config" && available)) {
      refreshed.push(`${rpc} ${directory}`);
      return Response.json({ refreshed: true });
    }
    return Response.json({ code: "not_found" }, { status: 404 });
  } });
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: "test", hostToken: "host", configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 0 }, corsOrigins: [],
    workspaces: [{ id: "von", name: "Vonku", path: outside, preset: "starter", workspaceType: "local", appFiles: "outside", baseUrl: engine.url.href },
      { id: "dnu", name: "Vnútri", path: inside, preset: "starter", workspaceType: "local", baseUrl: engine.url.href }],
    authorizedRoots: [outside, inside], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "pretty", logRequests: false };
  const server = await startServer(config);
  const reload = (id: string) => fetch(`http://127.0.0.1:${server.port}/workspace/${id}/engine/reload`, { method: "POST", headers: { authorization: "Bearer test", "x-legalwork-host-token": "host", "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(15_000) });
  try {
    expect((await reload("von")).status).toBe(200);
    expect((await reload("dnu")).status).toBe(200);
    expect(refreshed).toEqual([`legalwork.managed-settings ${outside}`, `lawoss.outside-config ${outside}`, `legalwork.managed-settings ${inside}`]);
    available = false;
    const refused = await reload("von");
    expect([refused.status, (await refused.json()).code]).toEqual([503, "outside_settings_unavailable"]);
  } finally {
    await server.stop(); engine.stop(true);
    await closeRuntimeOpencodeConfig(config);
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    await removeTestDir(root);
  }
}, 30_000);
