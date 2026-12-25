import { t } from "@/i18n";
import { withoutLawossHome } from "../home-workspace";
/**
 * Prístup k serveru a k workspace-om mimo session-route — rovnaký recept, aký
 * používa settings-route, len bez jej stavu. Nič z toho nie je nové API:
 * skladá existujúce helpery upstreamu.
 */
import { workspaceBootstrap } from "@/app/lib/desktop";
import type { WorkspaceInfo } from "@/app/lib/desktop-types";
import { createLegalworkServerClient, readLegalworkServerSettings, type LegalworkServerClient } from "@/app/lib/legalwork-server";
import { okfConnectionForRemount, rememberOkfConnection, storedSettingsKey, workspaceConnectionKey } from "@/lawoss/shell/route-snapshot";
import { createClient, unwrap } from "@/app/lib/opencode";
import { sendSessionCommand, sendSessionPrompt } from "@/app/lib/system-reminder";
import { toSessionTransportDirectory, type TransportDirectory } from "@/app/lib/session-scope";
import { resolveWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import { isDesktopRuntime } from "@/app/utils";
import { saveSessionDraft } from "@/react-app/domains/session/sync/draft-store";
import { useComposerStateStore } from "@/react-app/domains/session/surface/composer-state-store";
import { resolveLegalworkConnection } from "@/react-app/shell/legalwork-connection";
import { mapDesktopWorkspace, mergeRouteWorkspaces, type RouteWorkspace } from "@/react-app/shell/route-workspaces";
import { readActiveWorkspaceId, writeLastSessionFor } from "@/react-app/shell/session-memory";
import { workspaceSessionRoute } from "@/react-app/shell/workspace-routes";
import { rememberCaseChatContext } from "./case-chat-context";

export type OkfConnection = {
  client: LegalworkServerClient | null;
  baseUrl: string;
  token: string;
  workspaces: RouteWorkspace[];
  activeWorkspaceId: string;
  authGeneration?: number;
};

/** Aktívne id musí patriť do zoznamu pre používateľa (bez domovského priestoru); inak prvý skutočný priečinok alebo prázdne. */
export function resolveActiveWorkspaceId(workspaces: readonly { id: string }[], activeId: string | null | undefined): string {
  return workspaces.find((workspace) => workspace.id === activeId)?.id ?? workspaces[0]?.id ?? "";
}

const authenticationGenerations = new Map<string, number>();
const authenticationGeneration = (base: string, token: string, hostToken: string | null | undefined): number => {
  const key = JSON.stringify([base, token, hostToken ?? ""]);
  let generation = authenticationGenerations.get(key);
  if (generation === undefined) { generation = authenticationGenerations.size + 1; authenticationGenerations.set(key, generation); }
  return generation;
};
/**
 * Rozpočet RAM (#367): rovnaké pripojenie dostane toho istého klienta. Cache obsahu OKF patrí klientovi (WeakMap),
 * a nový klient pri každej 15 s obnove by ju zakaždým začal odznova (akceptácia 8. 11.: ~107 čítaní za sekundu).
 * Iný server, token alebo token hostiteľa = nový klient a nová cache. Drží sa len posledný.
 */
let lastOkfClient: { key: string; client: LegalworkServerClient } | null = null;
export function okfConnectionClient(baseUrl: string, token: string, hostToken?: string): LegalworkServerClient {
  const key = JSON.stringify([baseUrl, token, hostToken ?? ""]);
  if (lastOkfClient?.key !== key) lastOkfClient = { key, client: createLegalworkServerClient({ baseUrl, token, hostToken }) };
  return lastOkfClient.client;
}

export async function loadOkfConnection(): Promise<OkfConnection> {
  let desktopWorkspaces: RouteWorkspace[] = [];
  if (isDesktopRuntime()) {
    try {
      const list = (await workspaceBootstrap()) as { workspaces?: WorkspaceInfo[] };
      desktopWorkspaces = (list.workspaces ?? []).map(mapDesktopWorkspace);
    } catch {
      // bridge down — the server list below still works
    }
  }
  const { normalizedBaseUrl, resolvedToken, resolvedHostToken } = await resolveLegalworkConnection();
  if (!normalizedBaseUrl || !resolvedToken) {
    const storedActiveId = readActiveWorkspaceId();
    return { client: null, baseUrl: "", token: "", workspaces: withoutLawossHome(desktopWorkspaces), activeWorkspaceId: storedActiveId ? resolveActiveWorkspaceId(withoutLawossHome(desktopWorkspaces), storedActiveId) : "" };
  }
  const client = okfConnectionClient(normalizedBaseUrl, resolvedToken, resolvedHostToken || undefined);
  const list = await client.listWorkspaces();
  const workspaces = withoutLawossHome(mergeRouteWorkspaces(list.items, desktopWorkspaces));
  const activeWorkspaceId = resolveActiveWorkspaceId(workspaces, readActiveWorkspaceId() ?? list.activeId);
  const connection = { client, baseUrl: normalizedBaseUrl, token: resolvedToken, workspaces, activeWorkspaceId, authGeneration: authenticationGeneration(normalizedBaseUrl, resolvedToken, resolvedHostToken) };
  // #418: a remount of the page (e.g. after closing Settings) starts from this connection while it is current.
  rememberOkfConnection({ settingsKey: storedSettingsKey(readLegalworkServerSettings()), connectionKey: workspaceConnectionKey(normalizedBaseUrl, resolvedToken, resolvedHostToken), connection });
  return connection;
}

/** #418: the last resolved connection while the stored settings are unchanged and no other connection resolved since. */
export const keptOkfConnection = (): OkfConnection | null => okfConnectionForRemount(storedSettingsKey(readLegalworkServerSettings()));

/**
 * Založí session vo workspace, uloží prompt ako draft (presne tak, ako to robí
 * upstream New Task) a vráti cestu, kam navigovať.
 */
export async function openSessionWithPrompt(
  connection: OkfConnection,
  workspace: RouteWorkspace,
  prompt: string,
  sessionDirectory?: TransportDirectory,
  /** P6: technical instructions for the model, sent hidden with the first message (`case-chat-context.ts`). */
  modelContext?: string,
): Promise<string> {
  const endpoint = resolveWorkspaceEndpoint(workspace, { baseUrl: connection.baseUrl, token: connection.token });
  if (!endpoint) throw new Error(t("lawoss.integrations.error.workspace_unavailable"));
  const directory = sessionDirectory ?? toSessionTransportDirectory(workspace.path);
  const opencode = createClient(endpoint.opencodeBaseUrl, directory || undefined, {
    token: endpoint.token,
    mode: "legalwork",
  });
  // LAWOSS v2: the proxy derives the chat location from the request scope, not the body; a case chat
  // names its subfolder there as well (the server still checks it lies inside the client).
  const session = await opencode.session.create(directory ? { location: { directory } } : {},
    directory ? { headers: { "x-opencode-directory": encodeURIComponent(directory) } } : undefined);
  saveSessionDraft(workspace.id, session.id, { text: prompt, mode: "prompt" });
  if (modelContext) rememberCaseChatContext(session.id, modelContext);
  // Pole pro zprávu čte koncept z paměťového úložiště composeru, ne z draft-store (ten nikdo nečte).
  useComposerStateStore.getState().setDraft(session.id, prompt);
  writeLastSessionFor(workspace.id, session.id);
  return workspaceSessionRoute(workspace.id, session.id);
}

/**
 * Otvorí rozhovor v priečinku klienta a rovno pošle príkaz skillu (MČ 16. 12. 2026: „Navrhnúť prípady pomocou AI“ má
 * návrh spustiť sám, nie predvyplniť správu). Súhlas s odoslaním obsahu dal advokát kliknutím pred volaním.
 */
export async function startSessionWithCommand(connection: OkfConnection, workspace: RouteWorkspace, command: string | null, args: string, model?: { providerID: string; modelID: string } | null): Promise<string> {
  const endpoint = resolveWorkspaceEndpoint(workspace, { baseUrl: connection.baseUrl, token: connection.token });
  if (!endpoint) throw new Error(t("lawoss.integrations.error.workspace_unavailable"));
  const directory = toSessionTransportDirectory(workspace.path);
  const opencode = createClient(endpoint.opencodeBaseUrl, directory || undefined, { token: endpoint.token, mode: "legalwork" });
  const session = await opencode.session.create(directory ? { location: { directory } } : {},
    directory ? { headers: { "x-opencode-directory": encodeURIComponent(directory) } } : undefined);
  // Bez príkazu (engine skill nevidí, napríklad zdedený z kancelárie) ide tá istá úloha ako obyčajná správa.
  if (command) await sendSessionCommand(opencode, { sessionID: session.id, command, arguments: args, model: model ? `${model.providerID}/${model.modelID}` : undefined, agent: "legalwork" });
  else await sendSessionPrompt(opencode, { sessionID: session.id, directory: directory || undefined, parts: [{ type: "text", text: args }], model: model ?? undefined, agent: "legalwork" });
  writeLastSessionFor(workspace.id, session.id);
  return workspaceSessionRoute(workspace.id, session.id);
}
