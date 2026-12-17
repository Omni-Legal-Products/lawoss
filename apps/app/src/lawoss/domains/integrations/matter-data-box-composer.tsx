import { isRetiredRemoteWorkspace } from "@legalwork/types/workspace";
import type { OkfConnection } from "../../okf/connection";
import { type localMatter, type OkfScope } from "../../okf/read-model";
import { revalidateScopeTarget } from "../../okf/scope-target";
import { DataBoxComposer, type ComposeInitial } from "./data-box-composer";

type Target = NonNullable<ReturnType<typeof localMatter>>;

export function MatterDataBoxComposer({
  connection,
  scope,
  target,
  initial,
  draftId,
  replyToMessageId,
  hasDraft,
  onDraftChange,
  startOpen,
  onClosed,
}: {
  connection: OkfConnection;
  scope: OkfScope;
  target: Target;
  /** A reply from the mailbox page: prefilled and opened at once. */
  initial?: ComposeInitial;
  draftId?: string;
  replyToMessageId?: string | null;
  hasDraft?: boolean;
  onDraftChange?: () => void;
  startOpen?: boolean;
  onClosed?: () => void;
}) {
  const { workspace, selected } = target;
  if (!connection.client?.hasDataBoxHostAccess || isRetiredRemoteWorkspace(workspace)) return null;
  async function revalidate() {
    const current = await revalidateScopeTarget(scope, connection, workspace.id);
    if (
      current.workspace.path !== workspace.path ||
      !current.read.matters.some((matter) => matter.path === selected.path)
    ) {
      throw new Error("case_folder_changed");
    }
  }
  return (
    <DataBoxComposer
      key={JSON.stringify([
        connection.baseUrl,
        connection.authGeneration,
        workspace.id,
        workspace.path,
        selected.path,
        draftId ?? "",
      ])}
      client={connection.client}
      matterTitle={selected.title}
      matterPath={selected.path}
      workspaceId={workspace.id}
      revalidate={revalidate}
      {...(initial ? { initial } : {})}
      {...(draftId ? { draftId } : {})}
      {...(replyToMessageId !== undefined ? { replyToMessageId } : {})}
      {...(hasDraft !== undefined ? { hasDraft } : {})}
      {...(onDraftChange ? { onDraftChange } : {})}
      {...(startOpen ? { startOpen } : {})}
      {...(onClosed ? { onClosed } : {})}
    />
  );
}
