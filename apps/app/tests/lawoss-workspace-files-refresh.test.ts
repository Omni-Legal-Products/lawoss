import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { documentClientIdentity } from "../src/react-app/domains/session/panel/document-processing";
import { workspaceFilesQuery } from "../src/react-app/domains/session/panel/workspace-files-query";

const client = { baseUrl: "https://server.invalid" };
const other = { ...client };

test("refresh only the selected directory, including after reconnecting to the same URL", async () => {
  const cache = new QueryClient();
  const key = ["workspace-files", "one", client.baseUrl, documentClientIdentity(client), "/client", "Checks"];
  const unrelated = [
    workspaceFilesQuery("two", client, "/client", "Checks"),
    workspaceFilesQuery("one", other, "/client", "Checks"),
    workspaceFilesQuery("one", client, "/moved", "Checks"),
    workspaceFilesQuery("one", client, "/client", "Checks/child"),
    workspaceFilesQuery("one", client, "/client", ""),
  ];
  try {
    for (const { queryKey } of unrelated) cache.setQueryData(queryKey, "unrelated");
    cache.setQueryData(key, "old");
    await cache.invalidateQueries(workspaceFilesQuery("one", client, "/client", "Checks"));
    expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
    for (const { queryKey } of unrelated) expect(cache.getQueryState(queryKey)?.isInvalidated).toBe(false);
  } finally {
    cache.clear();
  }
});
