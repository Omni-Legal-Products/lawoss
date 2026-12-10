import { isCommercialSurfaceHidden, isWikiHidden } from "./feature-flags";

type WithPreset = { preset?: string | null };

/**
 * Systémové priestory skrytých upstream plôch: wiki „Legal Research“ a priestor Asistenta.
 * V Nastaveniach ich nemožno vybrať, lebo ich API je len pre vlastníka wiki a appka
 * by vtedy hlásila workspace_not_found (alfa z dev 9d3b008, Poskytovatelia AI).
 */
export function isHiddenSystemWorkspace(workspace: WithPreset): boolean {
  return (workspace.preset === "wiki" && isWikiHidden())
    || (workspace.preset === "main-assistant" && isCommercialSurfaceHidden("assistant"));
}

export function withoutHiddenSystemWorkspaces<T extends WithPreset>(list: readonly T[]): T[] {
  return list.filter(item => !isHiddenSystemWorkspace(item));
}
