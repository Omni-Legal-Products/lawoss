import { createEngineClient, workspaceEngineLocation } from "./engine-client.js";
import { engineProjectStatus } from "./engine-project.js";
import { findApiError } from "./errors.js";
import type { NativeConfig } from "./native-opencode-config.js";
import type { ConfigEntry } from "@opencode/client";
import type { EngineProjectStatus } from "@legalwork/types/engine-project";
import { legalworkRuntimeConfigFilePath } from "./engine-storage.js";
import { orgChatEngineIds } from "./org-policy-ai.js";
import { resolveWorkspaceOpencodeConnection } from "./opencode-connection.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";
import { isLocalRuntimeEndpoint } from "./native-shared-values.js";

type Definitions = NativeConfig["providers"];
export type ProviderDisplayMetadata = Record<string, { hasCustomEndpoint: boolean; editable: boolean; chatCompletionsOnly?: boolean }>;
const hasEndpoint = (value: unknown) => typeof value === "string" && value.length > 0;

/** These flags describe safe endpoint capabilities and ownership. Managed settings belong
 * to LegalWork; native-project sources require resolved document provenance. */
export async function nativeProviderDisplay(config: ServerConfig, workspace: WorkspaceInfo, definitions: {
  authored: Definitions; owned: Definitions; combined: Definitions;
}, resolved?: { entries: ConfigEntry[]; project: EngineProjectStatus }): Promise<ProviderDisplayMetadata> {
  const firm = new Set(await orgChatEngineIds(config));
  const display = Object.fromEntries(Object.entries(definitions.combined ?? {}).map(([id, provider]) => [id, {
    hasCustomEndpoint: hasEndpoint(provider.settings?.baseURL),
    ...(isLocalRuntimeEndpoint(provider.settings?.baseURL) ? { chatCompletionsOnly: true } : {}),
    editable: !firm.has(id) && Object.hasOwn(definitions.owned ?? {}, id) && !Object.hasOwn(definitions.authored ?? {}, id),
  }]));
  if (config.engineConfigurationMode === "managed" || !resolveWorkspaceOpencodeConnection(config, workspace).baseUrl) return display;
  const project = resolved?.project ?? await engineProjectStatus(config, workspace);
  if (project.state !== "ready") return display;
  const entries = resolved?.entries ?? await createEngineClient(config, workspace).config.get({ location: workspaceEngineLocation(workspace) }).catch(error => {
    if (findApiError(error)?.code === "opencode_unavailable") return undefined;
    throw error;
  });
  if (!entries) return display;
  for (const entry of entries) if (entry.type === "document") {
    for (const [id, provider] of Object.entries(entry.info.providers ?? {})) display[id] = {
      hasCustomEndpoint: provider.settings?.baseURL === undefined ? display[id]?.hasCustomEndpoint === true : hasEndpoint(provider.settings.baseURL),
      ...((provider.settings?.baseURL === undefined ? display[id]?.chatCompletionsOnly === true : isLocalRuntimeEndpoint(provider.settings.baseURL)) ? { chatCompletionsOnly: true } : {}),
      editable: !firm.has(id) && Object.hasOwn(definitions.owned ?? {}, id) && entry.path !== undefined
        // LAWOSS: providers shared by all clients are published in the app's common document, not in the client's projection (as in mcp.ts).
        && (entry.path === project.projection.path || entry.path === legalworkRuntimeConfigFilePath(config)),
    };
  }
  return display;
}
