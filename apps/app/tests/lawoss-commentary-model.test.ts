import { describe, expect, test } from "bun:test";
import type {
  CommentaryCatalogItem,
  CommentaryChapterSummary,
  CommentaryProvisionDetail,
  CommentaryProvisionSummary,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import {
  buildAskAgentPrompt,
  buildCitationText,
  buildVerifyDiffPrompt,
  DEFAULT_JURISDICTION_FILTER,
  formatCacheBytes,
  groupProvisionsByChapter,
  looksLikeCitationQuery,
  partitionCatalog,
} from "../src/lawoss/domains/commentary/commentary-model";

const sampleProvision: CommentaryProvisionDetail = {
  repo: "komentar-obcansky-zakonik-89-2012",
  lawTitle: "Občanský zákoník",
  lawNumber: "89/2012 Sb.",
  jurisdiction: "cz",
  chapterFile: "01-obecna-cast.md",
  chapterTitle: "Obecná část",
  provisionKey: "par-1",
  provisionLabel: "§ 1",
  heading: "Předmět úpravy",
  consolidationDate: "2026-01-01",
  sections: {
    wording: "(1) Ustanovení právního řádu upravující vzájemná práva a povinnosti osob vytvářejí ve svém souhrnu soukromé právo.",
    commentary: "Základní vymezení předmětu a autonomie vůle.",
    crossReferences: "Viz § 2 a § 3.",
    practicalImpact: "",
    caseLaw: "",
    counterarguments: "",
    conclusion: "",
  },
  crossRefs: [
    { label: "§ 2", targetProvisionKey: "par-2" },
    { label: "§ 3", targetProvisionKey: "par-3" },
  ],
  linkedCaseCards: [],
  rawMarkdown: "## § 1 Předmět úpravy",
  sourceUrl: "https://open-commentary.com/cz/komentar-obcansky-zakonik-89-2012",
  prevProvisionKey: null,
  nextProvisionKey: "par-2",
  secondarySourceNotice: "Open Commentary je sekundární analytický pramen.",
};

describe("commentary-model", () => {
  test("predvolený filter jurisdikcií je CZ/SK", () => {
    expect(DEFAULT_JURISDICTION_FILTER).toBe("cz,sk");
  });

  test("partitionCatalog rozdelí pripnuté a ostatné predpisy bez zmeny poradia", () => {
    const mk = (repo: string, pinned: boolean): CommentaryCatalogItem => ({
      repo,
      jurisdiction: "cz",
      lawNumber: null,
      shortCode: null,
      title: repo,
      description: null,
      url: `https://github.com/LexaurinTheDog/${repo}`,
      defaultBranch: "main",
      updatedAt: "2026-01-01T00:00:00Z",
      pinned,
      defaultPinned: pinned,
      syncState: "remote",
      consolidationDate: null,
      provisionCount: 0,
      chapterCount: 0,
      caseCardCount: 0,
      sizeBytes: 0,
    });
    const res = partitionCatalog([mk("a", false), mk("b", true), mk("c", false), mk("d", true)]);
    expect(res.pinned.map((x) => x.repo)).toEqual(["b", "d"]);
    expect(res.others.map((x) => x.repo)).toEqual(["a", "c"]);
  });

  test("groupProvisionsByChapter zoskupí paragrafy podľa kapitol a filtruje podľa dotazu", () => {
    const chapters: CommentaryChapterSummary[] = [
      { filename: "01.md", title: "Časť prvá", partLabel: null, rangeLabel: null, sortOrder: 1, provisionCount: 2 },
      { filename: "02.md", title: "Časť druhá", partLabel: null, rangeLabel: null, sortOrder: 2, provisionCount: 1 },
    ];
    const provisions: CommentaryProvisionSummary[] = [
      { provisionKey: "par-1", provisionLabel: "§ 1", heading: "Úvod", chapterFile: "01.md", sortOrder: 1 },
      { provisionKey: "par-2", provisionLabel: "§ 2", heading: "Výklad", chapterFile: "01.md", sortOrder: 2 },
      { provisionKey: "par-10", provisionLabel: "§ 10", heading: "Náhrada škody", chapterFile: "02.md", sortOrder: 3 },
    ];
    expect(groupProvisionsByChapter(chapters, provisions)).toHaveLength(2);
    const filtered = groupProvisionsByChapter(chapters, provisions, "škody");
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.provisions[0]?.provisionKey).toBe("par-10");
  });

  test("buildVerifyDiffPrompt a buildCitationText zachovajú citáciu aj varovanie po novele", () => {
    const verification: PrimaryVerificationResult = {
      status: "verified",
      source: "esbirka",
      jurisdiction: "cz",
      lawTitle: "Občanský zákoník",
      citation: "89/2012 Sb., § 1",
      provisionLabel: "§ 1",
      officialText: "Aktuální znění z e-Sbírky...",
      effectiveFrom: "2026-07-01",
      effectiveTo: null,
      verifiedAt: "2026-12-15T00:00:00Z",
      sourceUrl: "https://www.e-sbirka.cz/sb/2012/89",
      amendedAfterConsolidation: true,
      message: null,
    };
    const promptCs = buildVerifyDiffPrompt(sampleProvision, verification, "cs");
    expect(promptCs).toContain("§ 1 (Občanský zákoník, 89/2012 Sb.)");
    expect(promptCs).toContain("zjištěna novela po datu konsolidace");
    expect(promptCs).toContain("Aktuální znění z e-Sbírky");

    const askSk = buildAskAgentPrompt(sampleProvision, "sk");
    expect(askSk).toContain("Najprv načítaj aktuálne znenie");

    expect(buildCitationText(sampleProvision)).toContain("§ 1 — Občanský zákoník (89/2012 Sb.)");
    expect(formatCacheBytes(0)).toBe("0 MB");
    expect(formatCacheBytes(12 * 1024 * 1024)).toBe("12.0 MB");
  });

  test("looksLikeCitationQuery rozpozná CZ aj SK citácie a ignoruje obyčajné slovo", () => {
    expect(looksLikeCitationQuery("§ 2910 OZ")).toBe(true);
    expect(looksLikeCitationQuery("čl. 36 Listiny")).toBe(true);
    expect(looksLikeCitationQuery("160/2015 137")).toBe(true);
    expect(looksLikeCitationQuery("OZ 2910")).toBe(true);
    expect(looksLikeCitationQuery("náhrada")).toBe(false);
    expect(looksLikeCitationQuery("ob")).toBe(false);
  });
});
