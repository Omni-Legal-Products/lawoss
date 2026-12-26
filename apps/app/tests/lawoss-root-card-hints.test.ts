import { expect, test } from "bun:test";
import { createLegalworkServerClient } from "../src/app/lib/legalwork-server";
import { readRootCards } from "../src/lawoss/lite/client-row-data";
import { resolveOpenClient } from "../src/lawoss/okf/open-client";

test("card readers send exact hints and still accept a full listing from an older server", async () => {
  const listings: string[][] = [];
  const reads: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/files/list")) {
      listings.push(url.searchParams.getAll("rootNameHint"));
      const names = url.pathname.includes("/matter/") ? ["other.md", "subject.md"] : ["other.md", "klient.md"];
      const entries = names.map(name => ({ name, path: name, kind: "file", size: 32 }));
      return Response.json({ entries, path: "", truncated: false });
    }
    const path = url.searchParams.get("path") ?? "";
    reads.push(path);
    return Response.json({ path, content: "---\ntitle: Čaj\n---\n", bytes: 20, updatedAt: 1 });
  } });
  try {
    const client = createLegalworkServerClient({ baseUrl: `http://127.0.0.1:${server.port}` });
    const parent = { id: "client", path: "/office/client", name: "Client" };
    const matter = { id: "matter", path: "/office/client/matter", name: "Matter" };
    expect((await readRootCards(client, [parent])).get(parent.id)).toEqual({ card: true, title: "Čaj" });
    expect(await resolveOpenClient(client, [parent, matter], matter.id)).toEqual({ workspaceId: parent.id, root: parent.path, title: "Čaj" });
    await client.listWorkspaceDirectory(parent.id, "");
    const cards = ["client.md", "klient.md"];
    const all = [...cards, "matter.md", "spis.md", "project.md", "projekt.md", "subject.md"];
    expect(listings).toEqual([cards, all, all, []]);
    expect(reads).toEqual(["klient.md", "klient.md"]);
  } finally { await server.stop(true); }
});
