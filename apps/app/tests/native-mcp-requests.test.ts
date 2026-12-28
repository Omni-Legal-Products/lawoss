import { expect, test } from "bun:test";
import { createClient } from "../src/app/lib/opencode";
import { pollMcpStatuses, readMcpStatuses } from "../src/react-app/domains/connections/native-mcp";

test("a passive status refresh never starts a workspace catalog or changes explicit reads", async () => {
  const seen: [string, string | null][] = [];
  const server = Bun.serve({ port: 0, fetch(request) {
    const url = new URL(request.url);
    seen.push([url.pathname, request.headers.get("x-lawoss-resident-only")]);
    return Response.json({ location: { directory: "/fixture" }, data: [] });
  } });
  try {
    const prefix = "/workspace/client/opencode";
    const client = createClient(new URL(prefix, server.url).href);
    await pollMcpStatuses(client, "/fixture", new AbortController().signal);
    expect(seen).toEqual([[`${prefix}/api/mcp`, "1"]]);
    await readMcpStatuses(client, "/fixture");
    expect(seen.slice(1)).toEqual([[`${prefix}/api/model`, null], [`${prefix}/api/mcp`, null]]);
  } finally { server.stop(true); }
});

test("cancelled MCP polling preserves shared native readiness without starting another read", async () => {
  const paths: string[] = [];
  let release = () => {};
  const ready = new Promise<void>(resolve => { release = resolve; });
  const server = Bun.serve({ port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    paths.push(path);
    if (path === "/api/model") await ready;
    return Response.json({ location: { directory: "/fixture" }, data: path === "/api/model" ? [] : [{ name: "research", status: { status: "connected" } }] });
  } });
  const client = createClient(String(server.url));
  const controller = new AbortController();
  try {
    const reading = readMcpStatuses(client, "/fixture", controller.signal);
    while (!paths.length) await Bun.sleep(1);
    controller.abort(new Error("Left the workspace"));
    release();
    await expect(reading).rejects.toThrow("Left the workspace");
    expect(paths).toEqual(["/api/model"]);
    expect(await readMcpStatuses(client, "/fixture")).toEqual({ research: { status: "connected" } });
    expect(paths).toEqual(["/api/model", "/api/mcp"]);
  } finally { release(); server.stop(true); }
});
