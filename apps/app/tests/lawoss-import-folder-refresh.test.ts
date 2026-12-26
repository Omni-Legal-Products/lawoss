import { expect, test } from "bun:test";
import { QueryClient, QueryObserver, type QueryFunctionContext } from "@tanstack/react-query";
import { createLegalworkServerClient, type LegalworkWorkspaceDirectoryList } from "../src/app/lib/legalwork-server";
import { readWorkspaceFolder, refreshImportedWorkspaceFiles } from "../src/react-app/domains/workspace/workspace-folder-reads";

const folder = "Checks";
const listing = (...names: string[]): LegalworkWorkspaceDirectoryList => ({
  path: folder, truncated: false, entries: names.map(name => ({ name, path: `${folder}/${name}`, kind: "file" })),
});
const before = listing("first.pdf");
const after = listing("first.pdf", "first (2).pdf", "synthetic-incomplete-scan.pdf");
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function observe(cache: QueryClient, workspaceId: string, initial?: LegalworkWorkspaceDirectoryList) {
  const reads: { signal?: AbortSignal; finish: (value: LegalworkWorkspaceDirectoryList) => void }[] = [];
  const client = {
    baseUrl: "http://127.0.0.1:8080",
    listWorkspaceDirectory: (_id: string, _path: string, options?: { signal?: AbortSignal }) =>
      new Promise<LegalworkWorkspaceDirectoryList>(finish => reads.push({ signal: options?.signal, finish })),
  };
  const queryKey = ["workspace-files", workspaceId, client.baseUrl, 1, "synthetic-root", folder];
  if (initial) cache.setQueryData(queryKey, initial);
  const options = { queryKey, staleTime: 15_000, queryFn: (ctx: QueryFunctionContext) => readWorkspaceFolder(client, workspaceId, folder, ctx) };
  const observer = new QueryObserver(cache, options);
  return { reads, queryKey, options, observer, stop: observer.subscribe(() => {}) };
}

test("a successful native copy supersedes the first folder read without affecting another workspace", async () => {
  const cache = new QueryClient();
  const own = observe(cache, "own"), other = observe(cache, "other");
  try {
    const refresh = refreshImportedWorkspaceFiles(cache, "own");
    await flush();
    expect(own.reads).toHaveLength(2);
    expect(own.reads[0].signal?.aborted).toBe(true);
    expect(other.reads).toHaveLength(1);
    expect(other.reads[0].signal?.aborted).toBe(false);
    expect(cache.getQueryState(other.queryKey)?.isInvalidated).toBe(false);
    own.reads[1].finish(after);
    await refresh;
    own.reads[0].finish(before);
    other.reads[0].finish(before);
    await flush();
    expect(cache.getQueryData(own.queryKey)).toEqual(after);
    expect(cache.getQueryData(other.queryKey)).toEqual(before);
  } finally { own.stop(); other.stop(); cache.clear(); }
});

test("two copies with cached data keep the final listing when the older response arrives last", async () => {
  const cache = new QueryClient();
  const own = observe(cache, "own", before);
  try {
    const first = refreshImportedWorkspaceFiles(cache, "own");
    await flush();
    const second = refreshImportedWorkspaceFiles(cache, "own");
    await flush();
    expect(own.reads).toHaveLength(2);
    expect(own.reads[0].signal?.aborted).toBe(true);
    own.reads[1].finish(after);
    own.reads[0].finish(listing("first.pdf", "first (2).pdf"));
    await Promise.all([first, second]);
    expect(cache.getQueryData(own.queryKey)).toEqual(after);
  } finally { own.stop(); cache.clear(); }
});

test("an inactive Files panel stays invalidated until remount despite a late pre-copy read", async () => {
  const cache = new QueryClient();
  const own = observe(cache, "own", before);
  try {
    const pending = own.observer.refetch();
    own.observer.setOptions({ ...own.options, enabled: false });
    await refreshImportedWorkspaceFiles(cache, "own");
    own.reads[0].finish(before);
    await pending;
    await flush();
    expect(own.reads).toHaveLength(1);
    expect(cache.getQueryState(own.queryKey)?.isInvalidated).toBe(true);
    own.stop();
    const remount = new QueryObserver(cache, own.options);
    const stop = remount.subscribe(() => {});
    try {
      expect(own.reads).toHaveLength(2);
      own.reads[1].finish(after);
      await flush();
      expect(remount.getCurrentResult().data).toEqual(after);
    } finally { stop(); }
  } finally { own.stop(); cache.clear(); }
});

test("a local panel does not join a pre-copy GET held by an independent reader", async () => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let count = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
    if (++count === 1) { started.resolve(); await release.promise; return Response.json(before); }
    return Response.json(after);
  } });
  const client = createLegalworkServerClient({ baseUrl: server.url.origin });
  const old = client.listWorkspaceDirectory("own", folder);
  try {
    await started.promise;
    const fresh = readWorkspaceFolder(client, "own", folder, { signal: new AbortController().signal });
    release.resolve();
    expect(await fresh).toEqual(after);
    expect(await old).toEqual(before);
    expect(count).toBe(2);
  } finally { release.resolve(); await old.catch(() => {}); server.stop(true); }
});

test("a remote folder keeps the default desktop transport", async () => {
  const client = { baseUrl: "https://remote.example", listWorkspaceDirectory: async (...args: unknown[]) => {
    expect(args).toEqual(["own", folder]);
    return before;
  } };
  expect(await readWorkspaceFolder(client, "own", folder, { signal: new AbortController().signal })).toEqual(before);
});
