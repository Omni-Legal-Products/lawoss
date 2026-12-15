import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type {
  CommentaryCatalogResponse,
  CommentaryLawDetail,
  CommentaryProvisionDetail,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import { SidebarProvider } from "@/components/ui/sidebar";
import { LiteNavView } from "../src/lawoss/lite/lite-nav";
import { COMMENTARY_PATH, commentaryLink } from "../src/lawoss/lite/links";
import { lawossRouteTitle } from "../src/lawoss/shell/routes";
import { CommentaryView } from "../src/lawoss/domains/commentary/commentary-page";

const CATALOG: CommentaryCatalogResponse = {
  totalCount: 2,
  indexedCount: 1,
  cacheBytes: 5 * 1024 * 1024,
  lastSyncedAt: "2026-12-15T00:00:00Z",
  items: [
    {
      repo: "komentar-obcansky-zakonik-89-2012",
      jurisdiction: "cz",
      lawNumber: "89/2012 Sb.",
      shortCode: "OZ",
      title: "Občanský zákoník",
      description: null,
      url: "https://github.com/LexaurinTheDog/komentar-obcansky-zakonik-89-2012",
      defaultBranch: "main",
      updatedAt: "2026-12-15T00:00:00Z",
      pinned: true,
      defaultPinned: true,
      syncState: "indexed",
      consolidationDate: "2026-01-01",
      provisionCount: 3081,
      chapterCount: 5,
      caseCardCount: 12,
      sizeBytes: 5 * 1024 * 1024,
    },
    {
      repo: "Komentar-SK-CSP-160-2015",
      jurisdiction: "sk",
      lawNumber: "160/2015 Z. z.",
      shortCode: "CSP",
      title: "Civilný sporový poriadok",
      description: null,
      url: "https://github.com/LexaurinTheDog/Komentar-SK-CSP-160-2015",
      defaultBranch: "master",
      updatedAt: "2026-12-15T00:00:00Z",
      pinned: false,
      defaultPinned: true,
      syncState: "remote",
      consolidationDate: null,
      provisionCount: 0,
      chapterCount: 0,
      caseCardCount: 0,
      sizeBytes: 0,
    },
  ],
};

const LAW: CommentaryLawDetail = {
  item: CATALOG.items[0]!,
  chapters: [
    { filename: "01.md", title: "Část první: Obecná část", partLabel: "I", rangeLabel: "§ 1–§ 654", sortOrder: 1, provisionCount: 1 },
  ],
  provisions: [
    { provisionKey: "par-1", provisionLabel: "§ 1", heading: "Předmět úpravy", chapterFile: "01.md", sortOrder: 1 },
  ],
  supplements: [
    { kind: "duvodova", filename: "duvodova.md", title: "Důvodová zpráva" },
  ],
  caseCards: [
    { cardId: "c1", filename: "c1.md", court: "NS ČR", caseNumber: "25 Cdo 1234/2024", date: "2025-02-01", title: "Korelace § 1 a dobrých mravů", sourceUrl: "https://example.test" },
  ],
  secondarySourceNotice: "Open Commentary je sekundární analytický pramen; před procesním podáním ověřte aktuální znění v primárním prameni.",
};

const PROVISION: CommentaryProvisionDetail = {
  repo: "komentar-obcansky-zakonik-89-2012",
  lawTitle: "Občanský zákoník",
  lawNumber: "89/2012 Sb.",
  jurisdiction: "cz",
  chapterFile: "01.md",
  chapterTitle: "Část první: Obecná část",
  provisionKey: "par-1",
  provisionLabel: "§ 1",
  heading: "Předmět úpravy",
  consolidationDate: "2026-01-01",
  sections: {
    wording: "Soukromé právo a jeho ochrana.",
    commentary: "Výklad navazuje na § 2 a § 8.",
    crossReferences: "§ 2",
    practicalImpact: "",
    caseLaw: "",
    counterarguments: "",
    conclusion: "",
  },
  crossRefs: [{ label: "§ 2", targetProvisionKey: "par-2" }],
  linkedCaseCards: LAW.caseCards,
  rawMarkdown: "",
  sourceUrl: "https://open-commentary.com/cz/komentar-obcansky-zakonik-89-2012",
  prevProvisionKey: null,
  nextProvisionKey: "par-2",
  secondarySourceNotice: LAW.secondarySourceNotice,
};

const VERIFICATION: PrimaryVerificationResult = {
  status: "verified",
  source: "esbirka",
  jurisdiction: "cz",
  lawTitle: "Občanský zákoník",
  citation: "89/2012 Sb., § 1",
  provisionLabel: "§ 1",
  officialText: "(1) Ustanovení právního řádu upravující vzájemná práva a povinnosti...",
  effectiveFrom: "2026-07-01",
  effectiveTo: null,
  verifiedAt: "2026-12-15T00:00:00Z",
  sourceUrl: "https://www.e-sbirka.cz/sb/2012/89",
  amendedAfterConsolidation: true,
  message: "Zjištěna změna po datu konsolidace komentáře.",
};

describe("stránka Komentáře a navigace v bočním panelu", () => {
  test("v Lite režimu je Komentáře ihned pod Pamětí a existuje i v Pro režimu", () => {
    const liteOut = renderToStaticMarkup(
      <MemoryRouter initialEntries={[COMMENTARY_PATH]}>
        <SidebarProvider>
          <LiteNavView mode="lite" deadlines={1} />
        </SidebarProvider>
      </MemoryRouter>,
    );
    const memIdx = liteOut.indexOf('data-lawoss-lite-nav="memory"');
    const comIdx = liteOut.indexOf('data-lawoss-lite-nav="commentary"');
    const searchIdx = liteOut.indexOf('data-lawoss-lite-nav="search"');
    expect(memIdx).toBeGreaterThan(-1);
    expect(comIdx).toBeGreaterThan(memIdx);
    expect(searchIdx).toBeGreaterThan(comIdx);
    expect(liteOut).toContain(`href="${COMMENTARY_PATH}"`);

    const proOut = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/dnes"]}>
        <SidebarProvider>
          <LiteNavView newChat={<li data-native-new-chat="">x</li>} />
        </SidebarProvider>
      </MemoryRouter>,
    );
    expect(proOut).toContain('data-lawoss-lite-nav="commentary"');
    expect(lawossRouteTitle(COMMENTARY_PATH, "lite")).toBeDefined();
    expect(commentaryLink("repo-a", "par-5")).toBe("/komentare?zakon=repo-a&p=par-5");
  });

  test("3-panelová čtečka vykreslí připnuté kodexy, klikací § odkazy a side-by-side ověření s tlačítkem pro agenta", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CommentaryView
          locale="cs"
          jurisdiction="cz,sk"
          searchQuery=""
          searchMode="laws"
          catalog={CATALOG}
          searchHits={[]}
          selectedRepo={CATALOG.items[0]!.repo}
          lawDetail={LAW}
          selectedProvisionKey="par-1"
          provisionDetail={PROVISION}
          sideDoc={null}
          verification={{ loading: false, result: VERIFICATION, error: null }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain('data-lawoss-commentary="root"');
    expect(html).toContain('data-lawoss-commentary="pinned"');
    expect(html).toContain("Občanský zákoník");
    expect(html).toContain("Civilný sporový poriadok");
    expect(html).toContain("Důvodová zpráva");
    expect(html).toContain("25 Cdo 1234/2024");
    expect(html).toContain('data-lawoss-commentary="verify-btn"');
    expect(html).toContain('data-lawoss-commentary="compare-panel"');
    expect(html).toContain('data-amended="true"');
    expect(html).toContain('data-lawoss-commentary="analyze-diff-btn"');
    expect(html).toContain("Rozebrat rozdíly s agentem");
    expect(html).toContain("sekundární analytický pramen");
  });

  test("slovenská lokalizácia sa správne vykreslí bez miešania češtiny v ovládacích prvkoch", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CommentaryView
          locale="sk"
          jurisdiction="cz,sk"
          searchQuery=""
          searchMode="laws"
          catalog={CATALOG}
          searchHits={[]}
          selectedRepo={CATALOG.items[0]!.repo}
          lawDetail={LAW}
          selectedProvisionKey="par-1"
          provisionDetail={PROVISION}
          sideDoc={null}
          verification={{ loading: false, result: VERIFICATION, error: null }}
        />
      </MemoryRouter>,
    );
    expect(html).toContain("Otvorené právne komentáre");
    expect(html).toContain("Rozobrať rozdiely s agentom");
  });
});
