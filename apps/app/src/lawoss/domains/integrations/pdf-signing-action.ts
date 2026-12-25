import { useAutogramFileAction } from "./autogram-file-action";
import { useChevron7FileAction } from "./chevron7-file-action";

type Selection = { workspaceId: string; serverUrl: string; relativePath: string };

/** PDF signing action for the current platform: Chevron7 on macOS, Autogram on Windows. */
export function usePdfSigningAction(selection: Selection | null, openInSource?: () => void) {
  const chevron7 = useChevron7FileAction(selection, openInSource);
  const autogram = useAutogramFileAction(selection, openInSource);
  return chevron7 ?? autogram;
}
