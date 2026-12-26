import { expect, test } from "bun:test";
import type { ContentSearchKind, ContentSearchResult } from "@legalwork/types/search";
import { visibleSearchResults } from "../src/lawoss/shell/visible-search-results";

function hits(kind: ContentSearchKind, count: number): ContentSearchResult[] {
  return Array.from({ length: count }, (_, i) => ({
    kind, id: String(i), workspaceId: "office", title: kind, excerpt: "", updatedAt: i,
  }));
}

test("all results keep their rank and the first 20 hits of each kind", () => {
  const files = hits("files", 21);
  const sessions = hits("sessions", 21);
  const interleaved = files.flatMap((file, i) => [file, sessions[i]!]);
  const late = [...hits("tasks", 20), ...hits("projects", 20)];
  const ranked = Object.freeze([...interleaved, ...late]);
  const visible = visibleSearchResults(ranked, "all");
  expect(visible).toEqual([...interleaved.slice(0, 40), ...late]);
  expect(visible[40]).toBe(late[0]);
});

test("a single kind shows up to 60 hits on each refresh", () => {
  const files = hits("files", 61);
  expect(visibleSearchResults([], "files")).toEqual([]);
  expect(visibleSearchResults(files.slice(0, 19), "files")).toEqual(files.slice(0, 19));
  const firstPage = files.slice(0, 60);
  expect(visibleSearchResults(firstPage, "files")).toEqual(firstPage);
  expect(visibleSearchResults(files, "files")).toEqual(firstPage);
  expect(visibleSearchResults(files, "all")).toEqual(files.slice(0, 20));
});

test("thousands of matching files do not hide a later hit of a different kind", () => {
  const files = hits("files", 6_000);
  const tasks = hits("tasks", 1);
  expect(visibleSearchResults([...files, ...tasks], "all")).toEqual([...files.slice(0, 20), ...tasks]);
});
