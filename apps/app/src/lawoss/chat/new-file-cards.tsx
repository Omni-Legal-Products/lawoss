/** @jsxImportSource react */
/**
 * LAWOSS: nový dokument má pod hotovou odpoveďou kartu, ktorou sa otvorí (MČ 10. 11. 2026).
 *
 * Upstream karty súborov pod odpoveďou 11. 10. 2026 zrušil a spolieha sa na odkaz v texte. Tu sú len súbory, ktoré
 * odpoveď vytvorila (`write`, `lawoss_files` `create_file`) a server ich na disku našiel. Čo odpoveď iba spomína alebo
 * cituje, má naďalej odkaz v texte.
 */
import type { UIMessage } from "ai";
import { AssistantSharedFileCard } from "@/components/chat/assistant-chat-cards";
import { canOpenArtifact, useArtifacts } from "@/lib/artifacts";
import { newFileSteps } from "./file-changes";

export function NewFileCards({ messages }: { messages: UIMessage[] }) {
  const files = useArtifacts(newFileSteps(messages)).filter(canOpenArtifact);
  return files.length ? <div data-lawoss-new-files="">
    {files.map((file) => <AssistantSharedFileCard key={file.id} file={{ path: file.legacy_target.value, title: file.name }} />)}
  </div> : null;
}
