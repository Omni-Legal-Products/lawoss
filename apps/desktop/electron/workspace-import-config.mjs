/**
 * Registers an imported workspace archive with the local LegalWork server and
 * reconciles the desktop workspace store selection with the server's activeId.
 *
 * @param {{
 *   input?: { archivePath?: string; targetDir?: string; name?: string | null },
 *   workspaceStore: {
 *     importConfig: (input?: { archivePath?: string; targetDir?: string; name?: string | null }) => Promise<{ selectedId: string; workspaces: Array<{ id: string; path: string; name: string; preset?: string }> }>,
 *     forgetWorkspace: (id: string) => Promise<unknown>,
 *     setSelectedWorkspace: (id: string) => Promise<unknown>,
 *   },
 *   server: { baseUrl: string; ownerToken?: string | null; clientToken?: string | null; hostToken?: string | null },
 *   fetchImpl?: typeof fetch,
 * }} params
 */
export async function importWorkspaceConfigToServer({ input = {}, workspaceStore, server, fetchImpl = fetch }) {
  const imported = await workspaceStore.importConfig(input);
  const selected = imported.workspaces.find(entry => entry.id === imported.selectedId);
  if (!selected) throw new Error("Imported project was not registered.");
  /** @type {Record<string, string>} */
  const headers = { "Content-Type": "application/json" };
  const bearer = server.ownerToken || server.clientToken;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (server.hostToken) headers["X-LegalWork-Host-Token"] = server.hostToken;
  const response = await fetchImpl(`${server.baseUrl.replace(/\/+$/, "")}/workspaces/local`, {
    method: "POST",
    headers,
    body: JSON.stringify({ folderPath: selected.path, name: selected.name, preset: selected.preset }),
  });
  if (!response.ok) throw new Error(await response.text());
  const result = await response.json();
  const registeredId = typeof result?.activeId === "string" && result.activeId.trim()
    ? result.activeId.trim()
    : typeof result?.workspace?.id === "string" && result.workspace.id.trim()
      ? result.workspace.id.trim()
      : selected.id;
  if (registeredId !== selected.id) await workspaceStore.forgetWorkspace(selected.id);
  return workspaceStore.setSelectedWorkspace(registeredId);
}
