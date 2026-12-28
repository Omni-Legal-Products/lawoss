import { expect, test } from "bun:test";
import { createClient } from "../src/app/lib/opencode";
import { ensureNativeCatalogReady } from "../src/app/lib/opencode-catalog-ready";
import { QueryClient } from "@tanstack/react-query";
import { fetchProviderList, observeProviderCatalog, providerListQueryKey, refreshObservedCatalog } from "../src/react-app/infra/provider-list-query";

const directory = "/fixture";
const prefix = "/workspace/client/opencode";
const paths = ["integration", "mcp", "model", "model/default", "provider"].map(route => `${prefix}/api/${route}`);

function catalog(resident: boolean) {
  const reads: Array<{ path: string; header: string | null }> = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    const header = request.headers.get("X-Lawoss-Resident-Only");
    reads.push({ path, header });
    if (!resident && header === "1") {
      return Response.json({ code: "mcp_inactive", message: "Inactive location" }, { status: 409 });
    }
    return Response.json({ location: { directory }, data: path.endsWith("/default") ? null : [] });
  } });
  const baseUrl = new URL(prefix, server.url).href;
  return { input: { client: createClient(baseUrl), baseUrl, directory }, reads, stop: () => server.stop(true) };
}

test("only background provider refreshes require a resident location on all five catalog reads", async () => {
  const { input, reads, stop } = catalog(true);
  try {
    await fetchProviderList(input, { residentOnly: true });
    expect(reads.map(read => read.path).sort()).toEqual(paths);
    expect(reads.map(read => read.header)).toEqual(paths.map(() => "1"));
    reads.length = 0;
    await fetchProviderList(input);
    expect(reads.map(read => read.path).sort()).toEqual(paths);
    expect(reads.map(read => read.header)).toEqual(paths.map(() => null));
  } finally { stop(); }
});

test("a refused passive model read neither blocks a concurrent explicit read nor evicts its cache", async () => {
  const { input: { client }, reads, stop } = catalog(false);
  try {
    const [passive, explicit] = await Promise.allSettled([
      ensureNativeCatalogReady(client, directory, { residentOnly: true }),
      ensureNativeCatalogReady(client, directory),
    ]);
    expect(passive.status).toBe("rejected");
    expect(explicit.status).toBe("fulfilled");
    expect(reads.map(read => read.header).sort()).toEqual(["1", null]);
    // A cached successful activation does not prove that the location is still resident.
    await expect(ensureNativeCatalogReady(client, directory, { residentOnly: true })).rejects.toThrow();
    expect((await ensureNativeCatalogReady(client, directory)).data).toEqual([]);
    expect(reads.slice(2)).toEqual([{ path: `${prefix}/api/model`, header: "1" }]);
  } finally { stop(); }
});

test("passive refresh preserves an idle catalog and cannot overwrite a newer foreground result", async () => {
  const cache = new QueryClient();
  const controller = new AbortController();
  const saved = { all: [], default: {}, connected: ["active"] };
  for (const resident of [false, true]) {
    const { input, reads, stop } = catalog(resident);
    const key = providerListQueryKey(input);
    try {
      cache.setQueryData(key, saved);
      const pending = refreshObservedCatalog(cache, input, true, controller.signal);
      if (resident) {
        const foreground = { ...saved, connected: ["updated"] };
        cache.setQueryData(key, foreground);
        await pending;
        expect(cache.getQueryData(key)).toEqual(foreground);
        await refreshObservedCatalog(cache, input, true, controller.signal);
        expect(cache.getQueryData(key)).toEqual({ all: [], default: {}, connected: [] });
      } else {
        await expect(pending).rejects.toThrow();
        expect(cache.getQueryData(key)).toEqual(saved);
        expect(reads.length).toBe(1);
      }
      expect(reads.every(r => r.header === "1")).toBe(true);
    } finally { stop(); cache.clear(); }
  }
});

test("a sign-in during a refused background request still refreshes the active catalog", async () => {
  const { input, stop } = catalog(false);
  const controller = new AbortController();
  const calls: boolean[] = [];
  let started = () => {}, finish = () => {};
  const entered = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  const client = Object.assign({}, input.client, { event: { async *subscribe() {
    yield { type: "server.connected" };
    await entered;
    yield { type: "credential.updated" };
    yield { type: "model.updated" };
    finish();
    await Bun.sleep(0);
    controller.abort();
  } } });
  try {
    await observeProviderCatalog(client, async passive => {
      calls.push(!!passive);
      if (passive) {
        started();
        await blocked;
        throw new Error("location is idle");
      }
    }, controller.signal);
    expect(calls).toEqual([true, false]);
  } finally { controller.abort(); stop(); }
});
