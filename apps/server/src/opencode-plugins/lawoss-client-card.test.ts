// Test 19. 12. 2026: the client card changes after an approval card, never after a typed „áno“.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { z } from "zod";
import { adoptWikiAgentSecret, wikiAgentSecret } from "./wiki-agent-secret.js";
import MemoryTools from "./lawoss-memory-tools.js";
import { lawossNativePlugin } from "./lawoss-native-test-support.js";

type Card = { permission: string; patterns: string[]; always: string[]; metadata: Record<string, unknown> };
const CARD = "---\nokf: 1\ntitle: \"1olej copy\"\nclient_type: fo\n---\n# Karta klienta\n";
let card = CARD;
let writes: Record<string, unknown>[] = [];
let server: ReturnType<typeof Bun.serve>;
let oldUrl: string | undefined, oldToken = "";

beforeEach(() => {
  card = CARD; writes = []; oldUrl = process.env.LEGALWORK_SERVER_URL; oldToken = wikiAgentSecret();
  server = Bun.serve({ port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/workspaces") return Response.json({ items: [{ id: "client", path: "/synthetic/Klienti/K1" }] });
    expect(url.pathname).toBe("/workspace/client/files/content");
    if (request.method === "GET") {
      return url.searchParams.get("path") === "client.md" ? Response.json({ path: "client.md", content: card }) : Response.json({ code: "file_not_found" }, { status: 404 });
    }
    const body = z.object({ path: z.string(), content: z.string(), expectedContent: z.string() }).parse(await request.json());
    writes.push(body);
    if (body.expectedContent !== card) return Response.json({ code: "conflict" }, { status: 409 });
    card = body.content;
    return Response.json({ ok: true });
  } });
  process.env.LEGALWORK_SERVER_URL = server.url.origin; adoptWikiAgentSecret("fixture-token");
});
afterEach(() => {
  server.stop(true);
  if (oldUrl === undefined) delete process.env.LEGALWORK_SERVER_URL; else process.env.LEGALWORK_SERVER_URL = oldUrl;
  adoptWikiAgentSecret(oldToken);
});

const chat = (ask: (card: Card) => Promise<void>) => ({ directory: "/synthetic/Klienti/K1", sessionID: "ses_client", ask });
const INPUT = { legal_name: "Kallisto s.r.o.", ico: "46946373", client_type: "po", registry_status: "verified", registry_source: "ORSR; RPO" };

test("one card with every field old → new, its own permission that always asks, then one conditional write", async () => {
  const plugin = await lawossNativePlugin(MemoryTools);
  const cards: Card[] = [];
  const result = JSON.parse(await plugin.tool.lawoss_client_card_update.execute(INPUT, chat(async request => { cards.push(request); })));
  expect(cards).toEqual([{ permission: "lawoss_client_card", patterns: ["client.md"], always: [], metadata: { lawossClientCard: { path: "client.md", client: "/synthetic/Klienti/K1", changes: [
    { field: "legal_name", before: "", after: "Kallisto s.r.o." }, { field: "ico", before: "", after: "46946373" }, { field: "client_type", before: "fo", after: "po" },
    { field: "registry_status", before: "", after: "verified" }, { field: "registry_source", before: "", after: "ORSR; RPO" }] } } }]);
  expect(result).toMatchObject({ changed: true, path: "client.md" });
  expect(writes).toHaveLength(1);
  expect(card).toContain("legal_name: \"Kallisto s.r.o.\"\n");
  expect(card.endsWith("---\n# Karta klienta\n")).toBe(true);
  const fixed = (await plugin.system()).join("\n");
  expect(fixed).toContain("never ask the lawyer to type a confirmation");
  expect(fixed).toContain("Never edit client.md with a file edit tool");
});

test("declined card writes nothing", async () => {
  const plugin = await lawossNativePlugin(MemoryTools);
  await expect(plugin.tool.lawoss_client_card_update.execute(INPUT, chat(async () => { throw Object.assign(new Error("Permission.DeclinedError"), { _tag: "Permission.DeclinedError" }); }))).rejects.toThrow("Permission.DeclinedError");
  expect(writes).toEqual([]);
  expect(card).toBe(CARD);
});

test("a card changed while the approval was open is not overwritten", async () => {
  const plugin = await lawossNativePlugin(MemoryTools);
  const result = JSON.parse(await plugin.tool.lawoss_client_card_update.execute(INPUT, chat(async () => { card = CARD.replace("client_type: fo", "client_type: iny"); })));
  expect(result).toMatchObject({ changed: false, code: "changed_meanwhile" });
  expect(writes).toEqual([]);
});

test("nothing to change and verified without a source: no card", async () => {
  const plugin = await lawossNativePlugin(MemoryTools);
  let asked = 0;
  const same = JSON.parse(await plugin.tool.lawoss_client_card_update.execute({ client_type: "fo" }, chat(async () => { asked++; })));
  expect(same).toMatchObject({ changed: false, code: "unchanged" });
  const unsourced = JSON.parse(await plugin.tool.lawoss_client_card_update.execute({ registry_status: "verified" }, chat(async () => { asked++; })));
  expect(unsourced).toMatchObject({ changed: false, code: "verified_without_source" });
  expect(asked).toBe(0);
  expect(writes).toEqual([]);
});
