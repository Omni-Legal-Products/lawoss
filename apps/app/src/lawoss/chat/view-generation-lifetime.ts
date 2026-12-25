import { usePanelTabStore } from "@/react-app/domains/session/panel/panel-tab-store";
import { draftRootId, useViewGenerationStore, type ViewGeneration } from "@/react-app/domains/views/view-generation";

type Chat = Pick<ViewGeneration, "serverUrl" | "workspaceId" | "sessionId">;
const chats = new Map<string, { readers: number; stop?: () => void }>();

/** A chat and its draft panels can outlive each other. Keep only the chains still open in a panel. */
export function retainViewChat(chat: Chat) {
  const key = JSON.stringify([chat.serverUrl, chat.workspaceId, chat.sessionId]);
  const lease = chats.get(key) ?? { readers: 0 };
  lease.stop?.();
  lease.stop = undefined;
  lease.readers++;
  chats.set(key, lease);

  function releaseDetached() {
    const { entries } = useViewGenerationStore.getState();
    const open = new Set(Object.values(usePanelTabStore.getState().sessions).flatMap(session =>
      session.tabs.flatMap(tab => tab.type === "view-draft" && tab.serverUrl === chat.serverUrl ? [tab.generationId] : [])));
    let retained = false;
    let next: typeof entries | undefined;
    for (const [id, entry] of Object.entries(entries)) {
      if (entry.sessionId !== chat.sessionId || entry.workspaceId !== chat.workspaceId || entry.serverUrl !== chat.serverUrl) continue;
      if (open.has(draftRootId(id, entries))) {
        retained = true;
        continue;
      }
      next ??= { ...entries };
      delete next[id];
    }
    if (next) useViewGenerationStore.setState({ entries: next });
    if (!retained) {
      lease.stop?.();
      chats.delete(key);
    }
    return retained;
  }

  return () => {
    if (--lease.readers || !releaseDetached()) return;
    lease.stop = usePanelTabStore.subscribe((state, previous) => {
      if (state.sessions !== previous.sessions) releaseDetached();
    });
  };
}
