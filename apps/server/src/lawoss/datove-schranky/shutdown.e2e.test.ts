import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { startServer, type StartedServer } from "../../server.js";
import { runtimeDbHandles } from "../../test-support/runtime-db-handles.js";
import { syntheticHostConfig } from "../test-support/host-config.js";
import { dataBoxCachePath } from "./cache.js";
import type { DataBoxDraftInput } from "./model.js";

const draft: DataBoxDraftInput = {
  id: "dr-shutdown", workspaceId: "ws_test", matterPath: "", matterTitle: "Klient",
  sender: "ds-test", recipient: "soud001", pickedRecipient: null, subject: "Rozepsaná zpráva",
  files: [], refs: {}, personal: false, messageType: "",
  title: { zakon: "", rok: "", paragraf: "", odstavec: "", pismeno: "" },
};

test("the last server releases the real mailbox SQLite handles and a restart reads the draft", async () => {
  const { root: temporary, config } = await syntheticHostConfig();
  const root = await realpath(temporary);
  config.configPath = join(root, "server.json");
  const previous = {
    LEGALWORK_RUNTIME_DB: process.env.LEGALWORK_RUNTIME_DB,
    LEGALWORK_STORAGE_STORE: process.env.LEGALWORK_STORAGE_STORE,
  };
  const servers: StartedServer[] = [];
  const start = async (configPath = config.configPath) => {
    const server = await startServer({ ...config, configPath });
    servers.push(server);
    return server;
  };
  const request = async (server: StartedServer, body?: DataBoxDraftInput) => {
    const response = await fetch(`http://127.0.0.1:${server.port}/lawoss/datove-schranky/koncepty`, {
      headers: { "X-LegalWork-Host-Token": config.hostToken, "Content-Type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    const result: unknown = await response.json();
    expect(response.status).toBe(200);
    return result;
  };
  const errors: unknown[] = [];
  try {
    process.env.LEGALWORK_RUNTIME_DB = join(root, "runtime.sqlite");
    delete process.env.LEGALWORK_STORAGE_STORE;
    const path = dataBoxCachePath(config);
    const released = async (database: string) => {
      for (const suffix of ["", "-wal", "-shm"]) {
        expect(await runtimeDbHandles(database + suffix)).toBe(0);
      }
    };
    const first = await start();
    const second = await start();
    expect(existsSync(path)).toBe(false);
    expect(await request(first, draft)).toMatchObject({ draft });
    expect(await request(second)).toMatchObject({ drafts: [draft] });
    if (process.platform !== "win32") expect(await runtimeDbHandles(path)).toBe(1);

    // Sharing a runtime DB never gives another vault access to the first profile's drafts.
    const otherConfig = join(root, "other", "server.json");
    const other = await start(otherConfig);
    expect(await request(other)).toEqual({ drafts: [] });
    await other.stop();
    await first.stop();
    await first.stop();
    expect(await request(second)).toMatchObject({ drafts: [draft] });
    if (process.platform !== "win32") expect(await runtimeDbHandles(path)).toBeGreaterThan(0);
    await second.stop();
    await released(path);
    await released(dataBoxCachePath({ configPath: otherConfig }));

    const restarted = await start();
    expect(await request(restarted)).toMatchObject({ drafts: [draft] });
    await restarted.stop();
    await released(path);
    await rm(root, { recursive: true });
    expect(existsSync(root)).toBe(false);
  } catch (error) {
    errors.push(error);
  } finally {
    for (const server of servers.reverse()) {
      try { await server.stop(); } catch (error) { errors.push(error); }
    }
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try { await rm(root, { recursive: true, force: true }); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "Mailbox shutdown and cleanup failed");
}, 20_000);
