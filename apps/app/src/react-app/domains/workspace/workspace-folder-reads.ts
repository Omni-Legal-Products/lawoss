import type { QueryClient, QueryFunctionContext } from "@tanstack/react-query";
import { isLoopbackLegalworkServerUrl, type LegalworkServerClient } from "@/app/lib/legalwork-server";

export function readWorkspaceFolder(
  client: Pick<LegalworkServerClient, "baseUrl" | "listWorkspaceDirectory">,
  workspaceId: string,
  path: string,
  context: Pick<QueryFunctionContext, "signal">,
) {
  // A local copy goes through IPC, so it cannot clear shared HTTP reads. A
  // signal opts out of sharing. Remote GETs must keep their desktop bridge.
  return isLoopbackLegalworkServerUrl(client.baseUrl)
    ? client.listWorkspaceDirectory(workspaceId, path, { signal: context.signal })
    : client.listWorkspaceDirectory(workspaceId, path);
}

export async function refreshImportedWorkspaceFiles(cache: QueryClient, workspaceId: string) {
  const filter = { queryKey: ["workspace-files", workspaceId] };
  // A pending first read can otherwise win after invalidation, especially
  // while the completed file tab has parked the Files panel.
  await cache.cancelQueries(filter);
  await cache.invalidateQueries(filter);
}
