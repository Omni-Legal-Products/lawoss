import { useEffect } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import type { Client, ModelRef, ProviderListItem } from "../../app/types";
import { dispatchNewProviders } from "../../app/lib/provider-events";
import { normalizeDirectoryPath } from "../../app/utils";
import { filterProviderList } from "../../app/utils/providers";
import { pickDefaultModel } from "../../lawoss/shell/default-model-pick";
import { filterSubscriptionModels, nativeConnectionSource } from "../../lawoss/providers/subscription-models";
import type { ProviderListView } from "../../app/types";
import { ensureNativeCatalogReady, invalidateNativeCatalogReady } from "../../app/lib/opencode-catalog-ready";
import { resolveLegalworkWorkspaceMount } from "../../app/lib/opencode";
import { createCoalescedRefresh } from "../shell/coalesced-refresh";
import { refetchWhileShown } from "../kernel/sync-events";
import { RETIRED_FREE_PROVIDER_IDS as UPSTREAM_RETIRED_FREE_PROVIDER_IDS, type NativeProviderDisplay } from "@legalwork/types/native-model-display";

/** 🟡 LAWOSS #231: upstream v0.3.26 už nevyraďuje `eigenwelt-free`; LAWOSS ho naďalej nikdy neponúka. */
/** LAWOSS: the retired free OpenCode Zen provider (its id, kept for the LAWOSS provider tests and filters). */
export const OPENCODE_ZEN_PROVIDER_ID = "opencode";
const RETIRED_FREE_PROVIDER_IDS: ReadonlySet<string> = new Set([...UPSTREAM_RETIRED_FREE_PROVIDER_IDS, "eigenwelt-free", OPENCODE_ZEN_PROVIDER_ID]);

export const PROVIDER_LIST_CACHE_MS = 5 * 60 * 1000;
const PROVIDER_LIST_QUERY_ROOT = ["opencode-provider-list"] as const;

export type ConnectedProviderSnapshot = Array<{
  id: string;
  name: string;
  source: ProviderListItem["source"];
  models: Record<string, ProviderListItem["models"][string]>;
}>;

export type ConnectedProviderSnapshotChange = {
  changed: boolean;
  previous: ConnectedProviderSnapshot | null;
  next: ConnectedProviderSnapshot;
};

const connectedProviderSnapshots = new Map<string, ConnectedProviderSnapshot>();
const connectedProviderSnapshotChanges = new Map<string, ConnectedProviderSnapshotChange>();
/** LAWOSS: engine folders that answered a catalog: a linked folder has another name there, a running case answers for its client. */
const engineFolders = new Map<string, Set<string>>();

export function providerListQueryKey(input: {
  baseUrl?: string | null;
  directory?: string | null;
}) {
  return [
    ...PROVIDER_LIST_QUERY_ROOT,
    input.baseUrl?.trim() ?? "",
    input.directory?.trim() ?? "",
  ] as const;
}

export async function refreshProviderListQueries(queryClient: QueryClient) {
  invalidateNativeCatalogReady();
  // Lists of workspaces not on screen are dropped, not kept stale: the reload
  // (or the server reloading those workspaces) may have changed them too, and a
  // stale list would show their models as unavailable when one is opened.
  queryClient.removeQueries({ queryKey: PROVIDER_LIST_QUERY_ROOT, type: "inactive" });
  // invalidateQueries already refetches active observers. Refetching again
  // starts a second full provider enumeration after the first one completes.
  await queryClient.invalidateQueries({ queryKey: PROVIDER_LIST_QUERY_ROOT });
}

type CatalogInput = {
  client: Client;
  baseUrl?: string | null;
  directory?: string | null;
};
export async function fetchProviderList(input: CatalogInput, options?: { residentOnly?: boolean; signal?: AbortSignal }): Promise<ProviderListView> {
  const request = options?.residentOnly ? { headers: { "X-Lawoss-Resident-Only": "1" }, signal: options.signal } : undefined;
  const location = input.directory?.trim() ? { directory: input.directory.trim() } : undefined;
  const models = await ensureNativeCatalogReady(input.client, input.directory?.trim(), options);
  if (models.location?.directory) {
    const key = connectedProviderSnapshotKey(input), folders = engineFolders.get(key) ?? new Set<string>();
    engineFolders.set(key, folders.add(normalizeDirectoryPath(models.location.directory)));
  }
  const [providers, modelDefault, integrations, mcp] = await Promise.all([
    input.client.provider.list({ location }, request),
    input.client.model.default({ location }, request), input.client.integration.list({ location }, request),
    input.client.mcp.list({ location }, request),
  ]);
  const connectorIntegrations = new Set(mcp.data.flatMap(server => server.integrationID ? [server.integrationID] : []));
  const byIntegration = new Map(integrations.data.map(integration => [integration.id, integration]));
  const all: ProviderListItem[] = providers.data.map(provider => {
    const display: typeof provider & NativeProviderDisplay = provider;
    const integration = byIntegration.get(provider.integrationID ?? provider.id);
    return {
      id: provider.id, name: provider.name,
      // LAWOSS: an active OAuth sign-in (ChatGPT subscription) stays `custom`, as in OpenCode 1.x: the subscription
      // filter and the free-model rule (zero catalogue price is not a public free endpoint) depend on it.
      source: nativeConnectionSource(integration),
      settings: provider.settings, integrationID: provider.integrationID, hasCustomEndpoint: display.legalwork?.hasCustomEndpoint,
      env: integration?.methods.flatMap(method => method.type === "env" ? method.names : []) ?? [],
      models: provider.activation === "disabled" ? {} : Object.fromEntries(
        models.data.filter(model => model.enabled !== false && model.providerID === provider.id).map(model => [model.id, model]),
      ),
    };
  });
  const known = new Set(all.map(provider => provider.id));
  for (const integration of integrations.data) {
    if (known.has(integration.id) || connectorIntegrations.has(integration.id)) continue;
    all.push({ id: integration.id, name: integration.name, source: "config", models: {}, env: integration.methods.flatMap(method => method.type === "env" ? method.names : []) });
  }
  const nativeDefault = modelDefault.data;
  // LAWOSS: ChatGPT subscription offers only models its account accepts, filtered before the snapshot.
  const value: ProviderListView = filterSubscriptionModels({
    all, connected: providers.data.filter(provider => provider.activation !== "disabled").map(provider => provider.id),
    default: nativeDefault && all.some(provider => provider.id === nativeDefault.providerID && provider.models[nativeDefault.id])
      ? { [nativeDefault.providerID]: nativeDefault.id } : {},
  });
  if (!options?.residentOnly) recordConnectedProviderSnapshot(input, value);
  return value;
}

export function getConnectedProviderItems(value: ProviderListView | null | undefined) {
  const connected = new Set(value?.connected ?? []);
  return (value?.all ?? []).filter(
    (provider) =>
      connected.has(provider.id) &&
      !RETIRED_FREE_PROVIDER_IDS.has(provider.id.trim().toLowerCase()) &&
      (provider.source !== "custom" || Object.keys(provider.models ?? {}).length > 0),
  );
}

export function getConnectedProviderSnapshot(value: ProviderListView | null | undefined): ConnectedProviderSnapshot {
  return getConnectedProviderItems(value)
    .map((provider) => ({
      id: provider.id,
      name: provider.name,
      source: provider.source,
      models: Object.fromEntries(
        Object.entries(provider.models ?? {}).sort(([a], [b]) => a.localeCompare(b)),
      ),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function isModelAvailableInConnectedProviders(
  value: ProviderListView | null | undefined,
  model: ModelRef | null | undefined,
) {
  if (!model?.providerID || !model.modelID) return true;
  return getConnectedProviderItems(value).some(
    (provider) => provider.id === model.providerID && Boolean(provider.models?.[model.modelID]),
  );
}

/** Choose a usable default without replacing a valid saved selection. */
export function getAvailableDefaultModel(value: ProviderListView, current: ModelRef | null): ModelRef | null {
  if (current && isModelAvailableInConnectedProviders(value, current)) return null;
  const providers = getConnectedProviderItems(value).filter(provider => Object.keys(provider.models).length > 0);
  const provider = (current ? providers.find(provider => provider.id === current.providerID) : undefined)
    ?? providers.find(provider => provider.id === "eigenwelt")
    ?? (current ? undefined : providers.find(provider => provider.models[value.default[provider.id]]) ?? providers[0]);
  if (!provider) return null;
  const preferred = value.default[provider.id];
  const modelID = preferred && provider.models[preferred] ? preferred : Object.keys(provider.models)[0];
  return modelID ? { providerID: provider.id, modelID } : null;
}

/**
 * How many providers can serve a model right now, counted from the SAME list
 * `isModelAvailableInConnectedProviders` reads.
 *
 * The composer decides between a red "model no longer available" label and the
 * connect-AI bar (trial / log in / bring your own) from those two answers
 * together, so they must come from one read. Counting a separately-refreshed
 * copy of the connected ids instead made signing out of Eigenwelt flash the
 * label first, while that copy still listed the provider the list had already
 * dropped.
 */
export function countConnectedProviders(
  value: ProviderListView | null | undefined,
  disabledProviderIds: string[] = [],
) {
  if (!value) return 0;
  return getConnectedProviderItems(filterProviderList(value, disabledProviderIds)).length;
}

/**
 * Pick a safe initial model when the user has connected exactly one provider.
 * With multiple providers there is no user-intent signal for choosing between
 * them, so the model picker remains responsible for that decision. Only a
 * tool-capable chat model qualifies (see pickDefaultModel).
 */
export function getDefaultModelForSingleConnectedProvider(
  value: ProviderListView | null | undefined,
): ModelRef | null {
  // LAWOSS: a retired free tier is never picked; session-route clears it again (endless loop).
  const providers = getConnectedProviderItems(value).filter((provider) => !RETIRED_FREE_PROVIDER_IDS.has(provider.id));
  return pickDefaultModel(providers, value?.default ?? {});
}

/** Retired free-tier provider ids now live in @legalwork/types; LAWOSS modules keep importing them from here. */
export { RETIRED_FREE_PROVIDER_IDS };

export function getConnectedProviderSnapshotChange(input: {
  baseUrl?: string | null;
  directory?: string | null;
}) {
  return connectedProviderSnapshotChanges.get(connectedProviderSnapshotKey(input)) ?? null;
}

function recordConnectedProviderSnapshot(
  input: {
    baseUrl?: string | null;
    directory?: string | null;
  },
  value: ProviderListView,
) {
  const key = connectedProviderSnapshotKey(input);
  const previous = connectedProviderSnapshots.get(key) ?? null;
  const next = getConnectedProviderSnapshot(value);
  const changed = previous !== null && JSON.stringify(previous) !== JSON.stringify(next);
  connectedProviderSnapshots.set(key, next);
  connectedProviderSnapshotChanges.set(key, { changed, previous, next });
  if (changed) {
    dispatchConnectedProviderChanges(previous, next);
  }
}

function connectedProviderSnapshotKey(input: {
  baseUrl?: string | null;
  directory?: string | null;
}) {
  return JSON.stringify(providerListQueryKey(input));
}

function dispatchConnectedProviderChanges(
  previous: ConnectedProviderSnapshot | null,
  next: ConnectedProviderSnapshot,
) {
  if (!previous) return;
  const previousById = new Map(previous.map((provider) => [provider.id, provider]));
  const newProviders = next.filter((provider) => !previousById.has(provider.id));
  const changedProviders = new Map<string, ConnectedProviderSnapshot[number]>();
  let newModelCount = 0;

  for (const provider of next) {
    const before = previousById.get(provider.id);
    if (!before) {
      newModelCount += Object.keys(provider.models).length;
      changedProviders.set(provider.id, provider);
      continue;
    }
    for (const [id, model] of Object.entries(provider.models)) {
      if (JSON.stringify(before.models[id]) !== JSON.stringify(model)) {
        newModelCount += 1;
        changedProviders.set(provider.id, provider);
      }
    }
  }

  if (newProviders.length === 0 && newModelCount === 0) return;

  dispatchNewProviders({
    providers: [...changedProviders.values()].map((provider) => {
      const firstModelId = Object.keys(provider.models)[0];
      return {
        id: provider.id,
        name: provider.name,
        providerId: provider.id,
        firstModelId,
        firstModelName: firstModelId ? provider.models[firstModelId]?.name ?? firstModelId : undefined,
      };
    }),
    newProviderCount: newProviders.length,
    newModelCount,
    source: "models_refresh",
  });
}

export function ensureProviderListQuery(
  queryClient: QueryClient,
  input: {
    client: Client;
    baseUrl?: string | null;
    directory?: string | null;
    force?: boolean;
  },
) {
  const options = {
    queryKey: providerListQueryKey(input),
    queryFn: () => fetchProviderList(input),
    gcTime: PROVIDER_LIST_CACHE_MS,
  };
  if (input.force) {
    return queryClient.fetchQuery({
      ...options,
      staleTime: 0,
    });
  }
  return queryClient.fetchQuery({
    ...options,
    staleTime: PROVIDER_LIST_CACHE_MS,
  });
}

type CatalogEvent = { type: string; location?: { directory: string } };
/** What the engine publishes whenever it starts a folder, not only after a change. */
const FOLDER_START_EVENTS = ["model.updated", "provider.updated", "integration.updated"];

/**
 * LAWOSS: the engine's event stream carries every folder, a catalog belongs to one. Re-reading it when ANOTHER folder
 * starts would open this one, close the other (RAM budget, #367) and so on without end, restarting all MCP servers
 * each time: a client's and its open case's catalog are on screen together. Sign-ins and reconnects concern everyone.
 */
export function concernsProviderCatalog(input: { baseUrl?: string | null; directory?: string | null }, event: CatalogEvent) {
  const folder = event.location?.directory;
  if (!folder || !FOLDER_START_EVENTS.includes(event.type)) return true;
  const requested = normalizeDirectoryPath(input.directory), answered = engineFolders.get(connectedProviderSnapshotKey(input));
  return (!requested && !answered) || normalizeDirectoryPath(folder) === requested || Boolean(answered?.has(normalizeDirectoryPath(folder)));
}

// Location-start events and the initial subscription replay can arrive after
// a workbook or OCR job retired this client. Reuse an existing snapshot until
// its engine is running again. Sign-in, explicit reload and reconnect keep the
// normal active query path. Never publish over a foreground refresh.
export async function refreshObservedCatalog(queryClient: QueryClient, input: CatalogInput, passive: boolean, signal: AbortSignal) {
  const queryKey = providerListQueryKey(input);
  const state = queryClient.getQueryState<ProviderListView>(queryKey);
  const refetchType = refetchWhileShown();
  if (passive && state?.data && refetchType === "active" && resolveLegalworkWorkspaceMount(input.baseUrl ?? "")) {
    if (signal.aborted || state.fetchStatus !== "idle") return;
    const value = await fetchProviderList(input, { residentOnly: true, signal });
    if (signal.aborted || queryClient.getQueryState(queryKey) !== state) return;
    recordConnectedProviderSnapshot(input, value);
    queryClient.setQueryData(queryKey, value);
    return;
  }
  if (!signal.aborted) await queryClient.invalidateQueries({ queryKey, exact: true, refetchType });
}

type CatalogRefresh = (passive?: boolean, signal?: AbortSignal) => Promise<void>;

/** Consume live events promptly; a slow catalog read must not block chat event subscribers. */
export async function observeProviderCatalog(client: Client, refresh: CatalogRefresh, signal: AbortSignal, concerns: (event: CatalogEvent) => boolean = () => true) {
  let needsActivation = false, connected = false;
  const schedule = createCoalescedRefresh(async () => {
    const passive = !needsActivation;
    needsActivation = false;
    // A refused passive read must not discard a sign-in queued during the request.
    await refresh(passive, signal).catch(() => {});
  });
  while (!signal.aborted) {
    try {
      for await (const event of client.event.subscribe({ signal })) {
        if (["server.connected", "model.updated", "provider.updated", "integration.updated", "credential.updated", "credential.switched", "models-dev.refreshed", "config.updated"].includes(event.type) && concerns(event)) {
          const firstConnection = event.type === "server.connected" && !connected;
          if (event.type === "server.connected") connected = true;
          if (!firstConnection && !FOLDER_START_EVENTS.includes(event.type)) needsActivation = true;
          invalidateNativeCatalogReady(client);
          void schedule().catch(() => {});
        }
      }
    } catch { /* Native streams are live-only; re-subscribe and re-read after reconnection. */ }
    if (!signal.aborted) await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
      const timer = setTimeout(finish, 1000);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

type CatalogConsumer = { client: Client; refresh: CatalogRefresh; concerns?: (event: CatalogEvent) => boolean };
type CatalogObserver = { consumers: Map<symbol, CatalogConsumer>; owner: CatalogConsumer; controller: AbortController };
const catalogObservers = new Map<string, CatalogObserver>();

/** One engine event subscription per catalog: every open chat of a project shares it instead of opening its own. */
export function shareProviderCatalogObserver(key: string, client: Client, refresh: CatalogRefresh,
  observe: typeof observeProviderCatalog = observeProviderCatalog, concerns?: (event: CatalogEvent) => boolean) {
  const id = Symbol(key), consumer: CatalogConsumer = { client, refresh, concerns };
  const start = (observer: CatalogObserver, owner: CatalogConsumer) => {
    observer.owner = owner;
    observer.controller = new AbortController();
    void observe(owner.client, owner.refresh, observer.controller.signal, owner.concerns);
  };
  let observer = catalogObservers.get(key);
  if (!observer) {
    observer = { consumers: new Map(), owner: consumer, controller: new AbortController() };
    catalogObservers.set(key, observer);
    start(observer, consumer);
  }
  observer.consumers.set(id, consumer);
  const shared = observer;
  return () => {
    if (!shared.consumers.delete(id) || shared.owner !== consumer) return;
    // The subscription's own chat went away: hand it to a remaining chat, or end it.
    shared.controller.abort();
    const next = shared.consumers.values().next().value;
    if (next) start(shared, next);
    else catalogObservers.delete(key);
  };
}

export function useProviderListQuery(input: {
  client: Client | null;
  baseUrl?: string | null;
  directory?: string | null;
  enabled?: boolean;
}) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const client = input.client;
    if (!client || input.enabled === false) return;
    const queryKey = providerListQueryKey(input);
    const catalog = { client, baseUrl: input.baseUrl, directory: input.directory };
    return shareProviderCatalogObserver(JSON.stringify(queryKey), client, async (passive, signal) => {
      if (signal) await refreshObservedCatalog(queryClient, catalog, !!passive, signal);
    }, undefined, event => concernsProviderCatalog(catalog, event));
  }, [input.client, input.baseUrl, input.directory, input.enabled, queryClient]);
  return useQuery({
    queryKey: providerListQueryKey(input),
    enabled: Boolean(input.client) && (input.enabled ?? true),
    staleTime: PROVIDER_LIST_CACHE_MS,
    gcTime: PROVIDER_LIST_CACHE_MS,
    queryFn: () => {
      if (!input.client) {
        return {
          all: [],
          connected: [],
          default: {},
        } satisfies ProviderListView;
      }
      return fetchProviderList({
        client: input.client,
        baseUrl: input.baseUrl,
        directory: input.directory,
      });
    },
  });
}
