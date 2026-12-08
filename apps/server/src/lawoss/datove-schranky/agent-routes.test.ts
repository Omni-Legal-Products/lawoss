import { expect, test } from "bun:test";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { chatClient, dataBoxRequest, listDataBoxes } from "../../opencode-plugins/lawoss-data-box-client.js";
import { workspaceToolHeaders } from "../../opencode-plugins/office-plugin-shared.js";
import { startServer } from "../../server.js";
import { grantWikiAgentSession } from "../../wiki/agent-access.js";
import { engineAgentSession } from "../test-support/engine-agent.js";
import { syntheticHostConfig } from "../test-support/host-config.js";

test("the native data box plugin reaches its four HTTP routes only in its registered workspace", async () => {
  const { root, config } = await syntheticHostConfig();
  const isolated = {
    LEGALWORK_DATA_DIR: join(root, "data"), LEGALWORK_RUNTIME_DB: join(root, "runtime.sqlite"),
    LEGALWORK_TOKEN_STORE: join(root, "tokens.json"), LEGALWORK_STORAGE_STORE: join(root, "storage.json"),
    LEGALWORK_SERVER_URL: "",
  };
  const previous = Object.keys(isolated).map(key => [key, process.env[key]] as const);
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let session: Awaited<ReturnType<typeof engineAgentSession>> | undefined;
  try {
    Object.assign(process.env, isolated);
    const office = await realpath(root);
    config.authorizedRoots = [office]; // macOS: tmpdir() is a symlink under /var, the workspaces live under /private/var
    for (const id of ["client-a", "client-b"]) {
      const path = join(office, id);
      await mkdir(path);
      config.workspaces.push({ id, name: id, path, workspaceType: "local", preset: "starter" });
    }
    server = await startServer(config);
    const base = `http://127.0.0.1:${server.port}`;
    process.env.LEGALWORK_SERVER_URL = base;
    session = await engineAgentSession(config, { sessionID: "data-box-chat", directory: join(office, "client-a") });
    const { context } = session;
    const own = await chatClient(context);
    const other = { ...own, id: "client-b" };
    expect(own.id).toBe("client-a");
    expect(await listDataBoxes(context, own)).toEqual([]);
    expect(await dataBoxRequest(context, other, "GET", "")).toMatchObject({ status: 403, code: "wiki_agent_workspace_denied" });

    // With no connected account, each operation reaches the real handler and stops before an ISDS call.
    const box = "/ds-0123456789ab";
    const operations = [
      [`${box}/zpravy`, "GET", undefined],
      [`${box}/hledat?dbId=soud001`, "GET", undefined],
      [`${box}/zpravy/123/import`, "POST", { spis: "." }],
    ] as const;
    for (const [path, method, body] of operations) {
      expect(await dataBoxRequest(context, own, method, path, { body })).toMatchObject({ status: 404, code: "data_box_account_not_found" });
      expect(await dataBoxRequest(context, other, method, path, { body }))
        .toMatchObject({ status: 403, code: "wiki_agent_workspace_denied" });
    }
    const send = { spis: ".", prijemce: "soud001", vec: "Test", prilohy: ["test.pdf"] };
    for (const workspace of [own, other]) {
      expect(await dataBoxRequest(context, workspace, "POST", `${box}/odeslat`, { body: send }))
        .toMatchObject({ status: 403, code: "wiki_agent_endpoint_denied" });
    }
    const sendUrl = `${base}/workspace/client-a/datove-schranky${box}/odeslat`;
    const headers = await workspaceToolHeaders(context);
    const submit = (headers: HeadersInit) => fetch(sendUrl, { method: "POST", headers, body: JSON.stringify(send) });
    // The normal workspace bearer can use the permitted list route, but cannot start either send dialog.
    const bearer = { authorization: `Bearer ${config.token}`, "content-type": "application/json" };
    expect((await fetch(`${base}/workspace/client-a/datove-schranky`, { headers: bearer })).status).toBe(200);
    const unauthorized: HeadersInit[] = [{}, bearer, { authorization: `Bearer ${config.hostToken}` }];
    for (const credentials of unauthorized) {
      const denied = await submit(credentials);
      expect(denied.status).toBe(401);
      expect(await denied.json()).toMatchObject({ code: "unauthorized" });
    }
    const host = { "x-legalwork-host-token": config.hostToken, "content-type": "application/json" };
    const accepted = await submit(host);
    expect(accepted.status).toBe(404);
    expect(await accepted.json()).toMatchObject({ code: "data_box_account_not_found", details: { delivery: "not_sent" } });
    // An authenticated engine request remains an agent even when host credentials are also present.
    const confused = await submit({ ...headers, ...host });
    expect(confused.status).toBe(403);
    expect(await confused.json()).toMatchObject({ code: "wiki_agent_endpoint_denied" });
    for (const [method, suffix] of [["GET", ""], ["POST", ""], ["PATCH", box], ["DELETE", box]]) {
      const settings = await fetch(`${base}/lawoss/datove-schranky${suffix}`, { method, headers });
      expect(settings.status).toBe(403);
      expect(await settings.json()).toMatchObject({ code: "wiki_agent_endpoint_denied" });
    }
    await grantWikiAgentSession(config, { sessionId: context.sessionID, directory: context.directory, scope: "viewer" });
    expect(await dataBoxRequest(context, own, "GET", "")).toMatchObject({ status: 403, code: "forbidden" });
  } finally {
    try { await server?.stop(); } finally {
      session?.restore();
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(root, { recursive: true, force: true });
    }
  }
});
