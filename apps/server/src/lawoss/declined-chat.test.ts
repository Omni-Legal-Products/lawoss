import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCode } from "@opencode/client";
import { inspectNativeEngineRecovery } from "../native-engine-recovery.js";
import { startServer } from "../server.js";
import type { ServerConfig } from "../types.js";
import { releaseDeclinedChat } from "./declined-chat.js";
import { fakeEngineV2, startRealEngineV2 } from "./test-support/fake-engine-v2.js";
import { removeTestDir } from "./test-support/remove-test-dir.js";
import { fixtureModel, scriptedCompletion } from "./test-support/scripted-engine.js";

const binary = process.env.LEGALWORK_TEST_OPENCODE_BIN;
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function folder() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-declined-chat-")));
  cleanups.push(() => removeTestDir(root));
  await mkdir(join(root, "Klient"));
  return { root, project: join(root, "Klient") };
}

/** Engine, ktorého odpovede určí test; zaznamená volania mimo čakania na koniec behu. */
function engine(state: { inbox?: unknown[]; revert?: unknown; parentID?: string }) {
  const calls: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/wait")) return new Response(null, { status: 204 });
    if (path.endsWith("/inbox")) return Response.json({ data: state.inbox ?? [] });
    if (request.method === "GET") return Response.json({ data: { id: path.split("/")[3], ...(state.revert ? { revert: state.revert } : {}), ...(state.parentID && path.endsWith("/ses_1") ? { parentID: state.parentID } : {}) } });
    calls.push(`${request.method} ${path}`);
    return new Response(null, { status: 204 });
  } });
  cleanups.push(() => server.stop(true));
  return { calls, client: OpenCode.make({ baseUrl: `http://127.0.0.1:${server.port}` }) };
}

test("zamietnutý chat sa uvoľní; ukončený, čakajúci ani vrátený chat sa nedotkne", async () => {
  const release = async (state: Parameters<typeof engine>[0], held: { id: string }[]) => {
    const target = engine(state);
    return { released: await releaseDeclinedChat({ client: target.client, sessionID: "ses_1", held: async () => held }), calls: target.calls };
  };
  const held = [{ id: "ses_1" }];
  expect(await release({}, held)).toEqual({ released: true, calls: ["DELETE /api/session/ses_1/revert"] });
  expect(await release({}, [{ id: "ses_2" }])).toEqual({ released: false, calls: [] });
  expect(await release({ parentID: "ses_2" }, [{ id: "ses_2" }])).toEqual({ released: true, calls: ["DELETE /api/session/ses_2/revert"] });
  expect(await release({ inbox: [{ id: "msg_1" }] }, held)).toEqual({ released: false, calls: [] });
  expect(await release({ revert: { messageID: "msg_1" } }, held)).toEqual({ released: false, calls: [] });
});

test("server uvoľní chat len po zamietnutí bez komentára", async () => {
  const { root, project } = await folder();
  const fake = fakeEngineV2({ sessions: [{ id: "ses_1", title: "Chat", directory: project, created: 1, updated: 1 }] });
  cleanups.push(() => fake.stop());
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: "client-token", hostToken: "host-token", configPath: join(root, "private", "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [{ id: "klient", name: "Klient", preset: "starter", path: project, workspaceType: "local", baseUrl: fake.url }],
    authorizedRoots: [project], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false };
  const released: string[] = [];
  config.releaseDeclinedChat = (sessionID) => { released.push(sessionID); };
  const server = await startServer(config);
  cleanups.push(() => server.stop());
  const reply = (body: unknown) => fetch(`http://127.0.0.1:${server.port}/workspace/klient/opencode/api/session/ses_1/permission/per_1/reply`,
    { method: "POST", headers: { authorization: "Bearer client-token", "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const body of [{ decision: "once" }, { decision: "reject", message: "Uprav to" }]) expect((await reply(body)).status).toBe(200);
  expect(released).toEqual([]);
  expect((await reply({ decision: "reject" })).status).toBe(200);
  expect(released).toEqual(["ses_1"]);
});

test.skipIf(!binary)("vydaný engine: po zamietnutí nezostane chat rozpracovaný a model sa znova neosloví", async () => {
  if (!binary) return;
  const { root, project } = await folder();
  let requests = 0;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (!(await request.text()).includes('"tools"')) return scriptedCompletion(undefined, "Názov"); // názov chatu
    return scriptedCompletion(++requests === 1 ? { name: "shell", id: "call_1", args: { command: "touch zapis.txt", description: "Zápis" } } : undefined);
  } });
  cleanups.push(() => model.stop(true));
  const home = join(root, "engine");
  const connection = await startRealEngineV2(binary, home, cleanups, { OPENCODE_CONFIG_CONTENT: JSON.stringify({ update: "disable", warming: false,
    ...fixtureModel(`http://127.0.0.1:${model.port}/v1`), permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "shell", resource: "*", effect: "ask" }] }) });
  const client = OpenCode.make({ baseUrl: connection.url, headers: { authorization: `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}` } });
  const held = async () => (await inspectNativeEngineRecovery(join(home, "engine.db"))).sessions;
  const location = { directory: project };
  const session = await client.session.create({ location, model: { providerID: "fixture", id: "fixture" } });
  await client.session.prompt({ sessionID: session.id, text: "Zapíš súbor." });
  let card: { id: string } | undefined;
  for (let attempt = 0; attempt < 200 && !card; attempt++) { card = (await client.permission.request.list({ location })).data[0]; if (!card) await Bun.sleep(50); }
  if (!card) throw new Error("Karta sa neobjavila.");
  await client.permission.reply({ sessionID: session.id, requestID: card.id, decision: "reject" });
  await client.session.wait({ sessionID: session.id });
  // Dôvod opravy: engine si chat po zamietnutí nechá na obnovu. Keď to prestane platiť, `declined-chat.ts` netreba.
  expect((await held()).map((item) => item.id)).toEqual([session.id]);
  expect(await releaseDeclinedChat({ client, sessionID: session.id, held })).toBe(true);
  await client.session.wait({ sessionID: session.id });
  expect(await held()).toEqual([]);
  expect(requests).toBe(1);
}, 60_000);
