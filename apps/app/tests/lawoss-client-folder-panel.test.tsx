import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createLegalworkServerClient } from "@/app/lib/legalwork-server";
import { MemoryRouter } from "react-router-dom";
import { ClientFolderPanel, summarizeFolder } from "../src/lawoss/lite/client-folder-panel";
import type { LegalworkWorkspaceDirectoryList } from "@/app/lib/legalwork-server";

const listing: LegalworkWorkspaceDirectoryList = {
  path: "", truncated: true,
  entries: [
    ...["notes.md", "AGENTS.md", ".private.md", "index.md", "~$draft.docx", "exhibit.pdf"].map(name => ({ kind: "file" as const, path: name, name })),
    { kind: "dir", path: "Research", name: "Research" },
  ],
};
test("a folder without case cards exposes source documents separately from recorded cases", () => {
  const summary = summarizeFolder(listing);
  expect([summary.files, summary.markdown, summary.folders]).toEqual([4, 3, 1]);
  expect(summary.documents.map(file => file.name)).toEqual(["index.md", "AGENTS.md", "notes.md"]);
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter><ClientFolderPanel workspaceId="example" client={createLegalworkServerClient({baseUrl:"http://localhost"})} projectId="example" root="/Clients/A & B" listing={listing} onOpen={() => {}} onRefresh={async () => {}} /></MemoryRouter></QueryClientProvider>);
  expect(html).toContain("Indexing folder");
  expect(html).toContain("/Clients/A &amp; B");
  expect(html).not.toContain("Find and register cases");
  expect(html).not.toContain(".private.md");
});

test("prípady navrhuje model z obsahu; návrhy z nadpisov sú len zbalené a bez hromadného zaevidovania (test 16. 12. 2026)", () => {
  const client = createLegalworkServerClient({ baseUrl: "http://localhost" });
  const queries = new QueryClient();
  const root = "/Clients/Example";
  queries.setQueryData(["client-folder-intake", client.baseUrl, "example", root], {
    run: "r1", state: "ready", files: 3, folders: 1, indexed: 3, partial: 0, skipped: 0, registered: 0, outside: false, issues: [],
    sources: [{ path: "notes.md", state: "indexed", hash: "a" }],
    cases: [{ title: "Changelog", source: "notes.md" }],
    suggestions: [{ title: "Dobrý deň,", source: "mail.html" }, { title: "Changelog 2026", source: "notes.md" }],
  });
  const render = (compact: boolean) => renderToStaticMarkup(<QueryClientProvider client={queries}><MemoryRouter><ClientFolderPanel workspaceId="example" client={client} projectId="example" root={root} compact={compact} onOpen={() => {}} onRefresh={async () => {}} /></MemoryRouter></QueryClientProvider>);
  const full = render(false);
  expect(full).toContain("Propose cases with AI");
  expect(full).toContain("data-lawoss-client-folder-ai");
  // MČ 16. 12. 2026: tlačidlo spúšťa návrh modelom priamo (potvrdenie na mieste), nie dialóg „Pridať priečinok“.
  expect(full).toMatch(/<button[^>]*data-lawoss-client-folder-ai=""/u);
  expect(full).not.toMatch(/href="\/welcome[^"]*"[^>]*data-lawoss-client-folder-ai/u);
  expect(full).not.toContain("Register cases");
  expect(full).not.toContain("Identified cases");
  expect(full).toMatch(/<details[^>]*data-lawoss-client-folder-by-name=""[^>]*>/u);
  expect(full).toContain("Suggestions from headings and file names (2)");
  // Návrhy z názvov už panel neotvárajú; tlačidlo na návrh modelom je aj v zbalenom riadku.
  const line = render(true);
  expect(line).toContain('data-lawoss-client-folder="compact"');
  expect(line).toContain("Propose cases with AI");
});
