import { isRetiredRemoteWorkspace } from "@legalwork/types/workspace";
import type { OkfConnection } from "../../okf/connection";
import { type localMatter, type OkfScope } from "../../okf/read-model";
import { revalidateScopeTarget } from "../../okf/scope-target";
import { DataBoxComposer } from "./data-box-composer";

type Target = NonNullable<ReturnType<typeof localMatter>>;

export function MatterDataBoxComposer({
  connection,
  scope,
  target,
}: {
  connection: OkfConnection;
  scope: OkfScope;
  target: Target;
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
      ])}
      client={connection.client}
      matterTitle={selected.title}
      matterPath={selected.path}
      workspaceId={workspace.id}
      revalidate={revalidate}
    />
  );
}
