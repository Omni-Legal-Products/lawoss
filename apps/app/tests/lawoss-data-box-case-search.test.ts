import { expect, test } from "bun:test";
import type { ContentSearchResult } from "@legalwork/types/search";
import {
  filterCaseSearchResults,
  filterChoicesLocally,
  foldSearchText,
  mapFileHitsToChoices,
  type CaseChoiceBase,
} from "../src/lawoss/domains/integrations/data-box-case-search";

const choices: CaseChoiceBase[] = [
  {
    key: "ws1::Spisy/2026-01-Novak",
    workspaceId: "ws1",
    matterPath: "Spisy/2026-01-Novak",
    clientLabel: "JUDr. Petr Novák",
    label: "Vymáhání pohledávky proti Alfa s.r.o.",
    matterRef: "NOV-1/2026",
    isRoot: false,
  },
  {
    key: "ws1::Spisy/2026-01-Novak/Podspis",
    workspaceId: "ws1",
    matterPath: "Spisy/2026-01-Novak/Podspis",
    clientLabel: "JUDr. Petr Novák",
    label: "Odvolání proti usnesení",
    matterRef: "NOV-1A/2026",
    isRoot: false,
  },
  {
    key: "ws1::",
    workspaceId: "ws1",
    matterPath: "",
    clientLabel: "JUDr. Petr Novák",
    label: "JUDr. Petr Novák (složka klienta)",
    matterRef: null,
    isRoot: true,
  },
  {
    key: "ws2::Spisy/Beta",
    workspaceId: "ws2",
    matterPath: "Spisy/Beta",
    clientLabel: "Beta a.s.",
    label: "Nájemní smlouva",
    matterRef: "BETA-9/2026",
    isRoot: false,
  },
];

test("foldSearchText and filterChoicesLocally match diacritics-insensitively across client, title and ref", () => {
  expect(foldSearchText("  Příliš Žluťoučký  ")).toBe("prilis zlutoucky");
  expect(filterChoicesLocally(choices, "")).toHaveLength(4);
  expect(filterChoicesLocally(choices, "pohledavky novak").map((c) => c.key)).toEqual([
    "ws1::Spisy/2026-01-Novak",
  ]);
  expect(filterChoicesLocally(choices, "BETA-9").map((c) => c.key)).toEqual([
    "ws2::Spisy/Beta",
  ]);
});

test("mapFileHitsToChoices maps nested paths to the deepest matter, falls back to client root, and caps at 2 snippets", () => {
  const hits: ContentSearchResult[] = [
    {
      kind: "files",
      id: "1",
      workspaceId: "ws1",
      title: "vyjadreni.pdf",
      path: "Spisy/2026-01-Novak/Podspis/04_Podani/vyjadreni.pdf",
      excerpt: "…odvolání proti usnesení o nákladech…",
      updatedAt: 1,
    },
    {
      kind: "files",
      id: "2",
      workspaceId: "ws1",
      title: "plna_moc.pdf",
      path: "00_K_zarazeni/plna_moc.pdf",
      excerpt: "Plná moc udělená advokátovi",
      updatedAt: 2,
    },
    {
      kind: "files",
      id: "3",
      workspaceId: "ws1",
      title: "a.docx",
      path: "Spisy/2026-01-Novak/a.docx",
      excerpt: "první dokument",
      updatedAt: 3,
    },
    {
      kind: "files",
      id: "4",
      workspaceId: "ws1",
      title: "b.docx",
      path: "Spisy/2026-01-Novak/b.docx",
      excerpt: "druhý dokument",
      updatedAt: 4,
    },
    {
      kind: "files",
      id: "5",
      workspaceId: "ws1",
      title: "c.docx",
      path: "Spisy/2026-01-Novak/c.docx",
      excerpt: "třetí dokument nad limit",
      updatedAt: 5,
    },
    {
      kind: "files",
      id: "6",
      workspaceId: "ws_other",
      title: "cizi.pdf",
      path: "Spisy/2026-01-Novak/cizi.pdf",
      excerpt: "jiný workspace",
      updatedAt: 6,
    },
    {
      kind: "sessions",
      id: "7",
      workspaceId: "ws1",
      title: "chat",
      path: "Spisy/2026-01-Novak/chat",
      excerpt: "chat není soubor",
      updatedAt: 7,
    },
  ];

  const mapped = mapFileHitsToChoices(hits, choices);
  expect(mapped.get("ws1::Spisy/2026-01-Novak/Podspis")).toEqual([
    {
      fileName: "vyjadreni.pdf",
      filePath: "Spisy/2026-01-Novak/Podspis/04_Podani/vyjadreni.pdf",
      excerpt: "…odvolání proti usnesení o nákladech…",
    },
  ]);
  expect(mapped.get("ws1::")).toEqual([
    {
      fileName: "plna_moc.pdf",
      filePath: "00_K_zarazeni/plna_moc.pdf",
      excerpt: "Plná moc udělená advokátovi",
    },
  ]);
  expect(mapped.get("ws1::Spisy/2026-01-Novak")).toHaveLength(2);
  expect(mapped.get("ws2::Spisy/Beta")).toBeUndefined();
});

test("filterCaseSearchResults enforces matter boundary, excludes hidden files & traversal, and deduplicates", () => {
  const items: ContentSearchResult[] = [
    { kind: "files", id: "1", workspaceId: "ws1", title: "zaloba.pdf", path: "/Spisy/A/zaloba.pdf", excerpt: "text 1", updatedAt: 1 },
    { kind: "files", id: "2", workspaceId: "ws1", title: "zaloba.pdf", path: "Spisy/A/zaloba.pdf", excerpt: "duplicita", updatedAt: 1 },
    { kind: "files", id: "3", workspaceId: "ws1", title: "jiny.pdf", path: "Spisy/B/jiny.pdf", excerpt: "mimo spis", updatedAt: 2 },
    { kind: "files", id: "4", workspaceId: "ws1", title: "tajne.json", path: "Spisy/A/.legalwork/secret.json", excerpt: "skrytý", updatedAt: 3 },
    { kind: "files", id: "5", workspaceId: "ws1", title: "escape", path: "Spisy/A/../secret.pdf", excerpt: "traversal", updatedAt: 4 },
  ];

  expect(filterCaseSearchResults(items, "Spisy/A").map((i) => i.path)).toEqual(["Spisy/A/zaloba.pdf"]);
  expect(filterCaseSearchResults(items, "").map((i) => i.path)).toEqual([
    "Spisy/A/zaloba.pdf",
    "Spisy/B/jiny.pdf",
  ]);
});
