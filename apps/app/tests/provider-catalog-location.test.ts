import { expect, test } from "bun:test";
import type { Client } from "../src/app/types";
import { concernsProviderCatalog, fetchProviderList, observeProviderCatalog } from "../src/react-app/infra/provider-list-query";

type Event = { type: string; location?: { directory: string } };
const updated = (directory?: string): Event => ({ type: "provider.updated", ...(directory ? { location: { directory } } : {}) });

/** Engine, ktorý na čítanie katalógu priečinka odpovie menom `answers` (skutočná cesta alebo bežiaci prípad). */
const engine = (answers: string) => {
  const reply = async (data: unknown) => ({ location: { directory: answers }, data });
  return { model: { list: () => reply([]), default: () => reply(null) }, provider: { list: () => reply([]) },
    integration: { list: () => reply([]) }, mcp: { list: () => reply([]) } } as unknown as Client;
};

test("katalóg klienta neprečíta znova štart iného priečinka, inak by sa nástroje reštartovali dookola", async () => {
  const events = [updated("/praxa/C001/Spisy/M001"), updated("/praxa/C002"), { type: "session.idle", location: { directory: "/praxa/C001" } },
    updated("/praxa/C001/"), { type: "credential.updated", location: { directory: "/praxa/C002" } }, updated()];
  const controller = new AbortController();
  const client = { event: { subscribe: async function* () { for (const event of events) { yield event; await Bun.sleep(0); } controller.abort(); } } } as unknown as Client;
  let reads = 0;
  await observeProviderCatalog(client, async () => { reads++; }, controller.signal, event => concernsProviderCatalog({ baseUrl: "http://a", directory: "/praxa/C001" }, event));
  // Vlastný priečinok, prihlásenie k poskytovateľovi kdekoľvek a udalosť bez priečinka katalóg obnovia, štart cudzích dvoch nie.
  expect(reads).toBe(3);
});

test("katalóg reaguje aj na meno priečinka, pod ktorým mu engine odpovedal", async () => {
  const linked = { baseUrl: "http://b", directory: "/odkaz/C001" };
  expect(concernsProviderCatalog(linked, updated("/skutocny/C001"))).toBe(false);
  await fetchProviderList({ client: engine("/skutocny/C001"), ...linked });
  expect(concernsProviderCatalog(linked, updated("/skutocny/C001"))).toBe(true);
  expect(concernsProviderCatalog(linked, updated("/odkaz/C001"))).toBe(true);
  expect(concernsProviderCatalog(linked, updated("/skutocny/C002"))).toBe(false);
  // Bez priečinka v požiadavke nevie, čí je: do prvej odpovede reaguje na všetko.
  expect(concernsProviderCatalog({ baseUrl: "http://b" }, updated("/skutocny/C002"))).toBe(true);
});
