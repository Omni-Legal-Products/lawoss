// LAWOSS: nástroje datových schránok volajú server s preukazom chatu; odoslanie sa nedá zapamätať a heslo v nich nie je.
import { afterEach, expect, test } from "bun:test";
import DataBoxTools, { DATA_BOX_SYSTEM } from "./lawoss-datove-schranky-tools.js";
import MemoryTools from "./lawoss-memory-tools.js";
import { lawossNativePlugin } from "./lawoss-native-test-support.js";
import { adoptWikiAgentSecret, wikiAgentSecret } from "./wiki-agent-secret.js";

type Seen = { method: string; path: string; search: string; body: unknown };
const BOX = { id: "ds-0123456789ab", label: "Kancelář", environment: "test", ownDbId: "adv0001", ownName: "Advokát Zkušební", allowSend: true, credentialState: "ok" };

const restore: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const undo of restore.splice(0).reverse()) await undo(); });

/** A stand-in for the LAWOSS server: records what the tools ask and answers as `reply` says. */
function server(boxes: unknown[] = [BOX]) {
  const seen: Seen[] = [];
  const oldUrl = process.env.LEGALWORK_SERVER_URL, oldToken = wikiAgentSecret();
  const listener = Bun.serve({ port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("x-legalwork-wiki-agent-token") !== "fixture-token" || request.headers.get("x-legalwork-wiki-agent-session") !== "ses_ds") return new Response("no chat credential", { status: 401 });
    if (url.pathname === "/workspaces") return Response.json({ items: [{ id: "practice", path: "/synthetic" }, { id: "client", path: "/synthetic/K1" }] });
    const entry = { method: request.method, path: url.pathname, search: url.search, body: request.method === "POST" ? await request.json() : null };
    seen.push(entry);
    return url.pathname === "/workspace/client/datove-schranky" ? Response.json({ accounts: boxes }) : Response.json({ ok: true });
  } });
  process.env.LEGALWORK_SERVER_URL = listener.url.origin;
  adoptWikiAgentSecret("fixture-token");
  restore.push(async () => {
    if (oldUrl === undefined) delete process.env.LEGALWORK_SERVER_URL; else process.env.LEGALWORK_SERVER_URL = oldUrl;
    adoptWikiAgentSecret(oldToken ?? "");
    await listener.stop(true);
  });
  return seen;
}
const context = { directory: "/synthetic/K1/Spisy/M001", sessionID: "ses_ds" };

test("the plugin offers only the four read and import tools, with small schemas and no credential argument", async () => {
  const plugin = await lawossNativePlugin(DataBoxTools);
  expect(Object.keys(plugin.tool)).toEqual(["lawoss_ds_schranky", "lawoss_ds_zpravy", "lawoss_ds_hledat", "lawoss_ds_importovat"]);
  const wire = JSON.stringify(Object.values(plugin.tool).map((tool) => [tool.description, tool.input]));
  expect(wire.length).toBeLessThan(6000);
  expect(wire).not.toMatch(/password|heslo|username/i);
  expect(plugin.tool.lawoss_ds_odeslat).toBeUndefined();
});

test("the text for the model is fixed and says when not to read or send", async () => {
  const plugin = await lawossNativePlugin(DataBoxTools);
  const first = await plugin.system("ses_a"), second = await plugin.system("ses_b");
  expect(first).toEqual([DATA_BOX_SYSTEM]);
  expect(second).toEqual(first);
  expect(DATA_BOX_SYSTEM).toContain("The lawyer selects the files and starts sending");
  expect(DATA_BOX_SYSTEM).not.toContain("lawoss_ds_odeslat");
  expect(DATA_BOX_SYSTEM).toContain("only when the lawyer asked");
  expect(DATA_BOX_SYSTEM).not.toMatch(/\d{4}-\d{2}-\d{2}/);
});

test("listing boxes asks no card; every tool that signs in to a box asks a card that cannot be remembered", async () => {
  server();
  const plugin = await lawossNativePlugin(DataBoxTools, context);
  await plugin.tool.lawoss_ds_schranky?.execute({}, context);
  expect(plugin.runtime.permissions).toEqual([]);
  await plugin.tool.lawoss_ds_zpravy?.execute({}, context);
  await plugin.tool.lawoss_ds_hledat?.execute({ dbId: "soud001" }, context);
  await plugin.tool.lawoss_ds_importovat?.execute({ zprava: "9001" }, context);
  expect(plugin.runtime.permissions).toMatchObject([
    { action: "lawoss_ds_zpravy", resources: ["*"], save: [] },
    { action: "lawoss_ds_hledat", resources: ["*"], save: [] },
    { action: "lawoss_ds_importovat", resources: ["*"], save: [] },
  ]);
});

test("invalid calendar days are refused before agent permission or server lookup", async () => {
  const seen = server();
  const plugin = await lawossNativePlugin(DataBoxTools, context);
  const list = plugin.tool.lawoss_ds_zpravy!;
  for (const input of [{ od: "2026-02-31" }, { do: "1900-02-29" }, { do: "0000-01-01" }]) {
    await expect(list.execute(input, context)).rejects.toThrow();
  }
  expect(plugin.runtime.permissions).toEqual([]);
  expect(seen).toEqual([]);
});

test("each tool that signs in to a box says that signing in delivers waiting messages", async () => {
  const plugin = await lawossNativePlugin(DataBoxTools);
  for (const name of ["lawoss_ds_zpravy", "lawoss_ds_hledat", "lawoss_ds_importovat"]) {
    expect(plugin.tool[name]?.description).toContain("Signs in to the data box, which delivers the messages waiting there (§ 17(3) Act 300/2008) and starts their deadlines");
  }
  expect(plugin.tool.lawoss_ds_schranky?.description).toContain("does not sign in");
});

test("each tool calls its route of this chat's client, with the only connected box and paths made absolute", async () => {
  const seen = server();
  const plugin = await lawossNativePlugin(DataBoxTools, context);
  expect(JSON.parse(await plugin.tool.lawoss_ds_schranky!.execute({}, context))).toEqual({ count: 1, boxes: [
    { id: BOX.id, name: "Kancelář", box: "adv0001", state: "connected", sending: "allowed", test: true, holder: "Advokát Zkušební" }] });
  await plugin.tool.lawoss_ds_zpravy!.execute({ smer: "odeslane", od: "2026-04-01", offset: 50 }, context);
  await plugin.tool.lawoss_ds_hledat!.execute({ schranka: "ds-ffffffffffff", ic: "12345678" }, context);
  await plugin.tool.lawoss_ds_importovat!.execute({ zprava: "9001" }, context);
  const calls = seen.filter((entry) => entry.path !== "/workspace/client/datove-schranky");
  expect(calls).toEqual([
    { method: "GET", path: `/workspace/client/datove-schranky/${BOX.id}/zpravy`, search: "?smer=odeslane&od=2026-04-01&offset=50", body: null },
    { method: "GET", path: "/workspace/client/datove-schranky/ds-ffffffffffff/hledat", search: "?ic=12345678", body: null },
    { method: "POST", path: `/workspace/client/datove-schranky/${BOX.id}/zpravy/9001/import`, search: "", body: { spis: "/synthetic/K1/Spisy/M001", smer: "prijate" } },
  ]);
});

test("with several boxes the tool asks which one instead of guessing", async () => {
  const seen = server([BOX, { ...BOX, id: "ds-aaaaaaaaaaaa", label: "Insolvence" }]);
  const plugin = await lawossNativePlugin(DataBoxTools, context);
  const several = JSON.parse(await plugin.tool.lawoss_ds_zpravy!.execute({}, context));
  expect(several.done).toBe(false);
  expect(several.error).toContain("ds-aaaaaaaaaaaa (Insolvence)");
  expect(seen.some((entry) => entry.path.endsWith("/zpravy"))).toBe(false);
});

test("lawoss_integrations names the connected data boxes next to the registers, and stays as it was without any", async () => {
  server();
  const plugin = await lawossNativePlugin(MemoryTools, context);
  plugin.runtime.mcp({ orsr: { status: "connected" } });
  const result = JSON.parse(await plugin.tool.lawoss_integrations!.execute({}, context));
  expect(result).toMatchObject({ count: 1, integrations: [{ name: "orsr", state: "connected" }],
    dataBoxes: [{ name: "Kancelář", box: "adv0001", state: "connected", sending: "allowed", test: true }] });
  expect(JSON.stringify(result)).not.toContain("username");
  for (const undo of restore.splice(0).reverse()) await undo();
  server([]);
  const none = JSON.parse(await plugin.tool.lawoss_integrations!.execute({}, context));
  expect(Object.keys(none)).not.toContain("dataBoxes");
});
