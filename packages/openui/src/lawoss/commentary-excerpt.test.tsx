import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createParser } from "@openuidev/react-lang";
import { OpenUIView, openUILibrary } from "../runtime";
import { CommentaryExcerpt } from "./commentary-excerpt";
import { COMMENTARY_EXCERPT_CATALOG } from "./commentary-excerpt-schema";

const SAMPLE = {
  version: 1,
  lawTitle: "Občanský zákoník",
  lawNumber: "89/2012 Sb.",
  jurisdiction: "cz",
  repo: "komentar-obcansky-zakonik-89-2012",
  provisionKey: "par-2910",
  provisionLabel: "§ 2910",
  heading: "Porušení zákonné povinnosti",
  consolidationDate: "2026-01-01",
  summary: "Kdo zaviněně poruší povinnost stanovenou zákonem a zasáhne tím do absolutního práva poškozeného, nahradí mu vzniklou újmu.",
  keyPoints: [
    "Protiprávní jednání vs. následek.",
    "Presumpce nedbalosti dle § 2911.",
  ],
  crossRefs: [{ label: "§ 2911", targetProvisionKey: "par-2911" }],
  primaryVerification: {
    status: "verified" as const,
    source: "esbirka" as const,
    citation: "89/2012 Sb., § 2910",
    effectiveFrom: "2014-01-01",
    amendedAfterConsolidation: false,
    sourceUrl: "https://www.e-sbirka.cz/sb/2012/89",
  },
  secondarySourceNotice: "Open Commentary je sekundární analytický pramen; před procesním podáním ověřte aktuální znění v primárním prameni.",
};

test("CommentaryExcerpt parses in live OpenUI catalog and renders inside OpenUIView", () => {
  const parsed = createParser(openUILibrary.toJSONSchema()).parse(COMMENTARY_EXCERPT_CATALOG.program);
  expect(parsed.meta.errors).toEqual([]);
  expect(parsed.queryStatements).toHaveLength(1);
  const program = `root = CommentaryExcerpt(${JSON.stringify([SAMPLE])})`;
  const html = renderToStaticMarkup(<OpenUIView program={program} />);
  expect(html).toContain('data-lawoss-commentary-card="excerpt"');
  expect(html).toContain("§ 2910");
  expect(html).toContain("e-Sbírka: ověřeno");
  expect(html).toContain("/komentare?zakon=komentar-obcansky-zakonik-89-2012&amp;p=par-2910");
  expect(html).toContain("sekundární analytický pramen");
});

test("CommentaryExcerpt handles incomplete row and rejects unsafe href / streaming links", () => {
  expect(renderToStaticMarkup(<CommentaryExcerpt rows={[]} />)).toContain('role="alert"');
  const html = renderToStaticMarkup(
    <CommentaryExcerpt
      rows={[
        {
          ...SAMPLE,
          primaryVerification: {
            ...SAMPLE.primaryVerification,
            amendedAfterConsolidation: true,
            sourceUrl: "javascript:alert(1)",
          },
        },
      ]}
    />,
  );
  expect(html).toContain('data-tone="amended"');
  expect(html).not.toContain("javascript:alert");
  const streamingHtml = renderToStaticMarkup(<CommentaryExcerpt rows={[SAMPLE]} streaming />);
  expect(streamingHtml).not.toContain("<a ");
});
