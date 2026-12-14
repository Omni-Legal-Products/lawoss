import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createParser } from "@openuidev/react-lang";
import { OpenUIView, openUILibrary } from "../runtime";
import { LegalComparison, legalSourceHref } from "./legal-comparison";
import { LEGAL_COMPARISON_CATALOG, LegalComparisonReportSchema } from "./legal-comparison-schema";
import fixture from "./legal-comparison.fixture.json";

test("the live catalog parses and the report survives the actual OpenUI runtime", () => {
  const parsed = createParser(openUILibrary.toJSONSchema()).parse(LEGAL_COMPARISON_CATALOG.program);
  expect(parsed.meta.errors).toEqual([]);
  expect(parsed.queryStatements).toHaveLength(1);
  expect(parsed.mutationStatements).toEqual([]);
  const program = `root = LegalComparisonReport(${JSON.stringify([fixture])})`;
  const html = renderToStaticMarkup(<OpenUIView program={program} />);
  expect(html).toContain('class="lw-legal-report"');
  expect(html).toContain("Podmienene použiteľné");
  expect(html).toContain("Len na porovnanie");
  expect(html.match(/class="lw-legal-law"/g)).toHaveLength(2);
  expect(html).toContain("Presné znenie");
  expect(html).toContain("9. decembra 2026");
});

test("general comparison suppresses case applicability and factual timeline even with extra data", () => {
  const html = renderToStaticMarkup(<LegalComparison rows={[{ ...fixture, mode: "A" }]} />);
  expect(html).toContain("Porovnanie právnej úpravy");
  expect(html).not.toContain('class="lw-legal-tag"');
  expect(html).not.toContain("Rozhodné dátumy");
  expect(html).toContain("Hlavné rozdiely");
});

test("a missing source cannot carry a positive applicability badge", () => {
  const data = structuredClone(fixture);
  data.questions[0].later.provisions = [];
  data.questions[0].later.status = "applicable";
  const html = renderToStaticMarkup(<LegalComparison rows={[data]} />);
  expect(html).toContain("Použiteľnosť zatiaľ neurčená");
  expect(html).toContain("Táto strana porovnania zostáva neúplná");
  expect(html).not.toContain('data-status="applicable"');
});

test("invalid data remains an explicit gap and oversized data is refused", () => {
  expect(renderToStaticMarkup(<LegalComparison rows={[]} />)).toContain('role="alert"');
  expect(renderToStaticMarkup(<LegalComparison rows={[{ title: "Incomplete" }]} />)).not.toContain("Stav overenia k");
  expect(LegalComparisonReportSchema.safeParse({ ...fixture, questions: Array(21).fill(fixture.questions[0]) }).success).toBe(false);
});

test("citations reject active content and credentials, escape source text, and disable links while streaming", () => {
  for (const href of ["javascript:alert(1)", "data:text/html,test", "file:///tmp/test", "http://example.test", "https://user:pass@example.test"]) expect(legalSourceHref(href)).toBeUndefined();
  expect(legalSourceHref("https://static.slov-lex.sk/test#p1")).toBe("https://static.slov-lex.sk/test#p1");
  const data = structuredClone(fixture);
  data.title = '<img src=x onerror="alert(1)">';
  const html = renderToStaticMarkup(<LegalComparison rows={[data]} streaming />);
  expect(html).toContain("&lt;img");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<a ");
});

test("the branded seal retains the canonical geometry and unique gradient identities", () => {
  const canonical = readFileSync(new URL("../../../../lawoss/brand/lawoss-mark.svg", import.meta.url), "utf8");
  const html = renderToStaticMarkup(<LegalComparison rows={[fixture]} />);
  for (const match of canonical.matchAll(/<path d="([^"]+)"/g)) expect(html).toContain(`d="${match[1]}"`);
  const ids = [...html.matchAll(/id="(lw-legal-gold-[^"]+)"/g)].map(match => match[1]);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
});

test("multiple questions retain separate pairs and verification is stable after serialization", () => {
  const data = JSON.parse(JSON.stringify({ ...fixture, questions: [fixture.questions[0], { ...fixture.questions[0], title: "Druhá otázka" }] }));
  const html = renderToStaticMarkup(<LegalComparison rows={[data]} />);
  expect(html.match(/class="lw-legal-pair"/g)).toHaveLength(2);
  expect(html.match(/class="lw-legal-law"/g)).toHaveLength(4);
  expect(html).toContain("9. decembra 2026");
  expect(html).not.toContain("nie je uložený");
});
