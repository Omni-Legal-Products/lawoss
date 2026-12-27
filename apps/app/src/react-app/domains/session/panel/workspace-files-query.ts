import { documentClientIdentity } from "./document-processing";

/** The same connection, project root and directory must own the read and its refresh. */
export function workspaceFilesQuery(
  workspaceId: string | null,
  client: { readonly baseUrl: string } | null,
  workspaceRoot: string,
  path: string,
) {
  return {
    queryKey: ["workspace-files", workspaceId, client?.baseUrl, client ? documentClientIdentity(client) : null, workspaceRoot, path] as const,
    exact: true,
  };
}
