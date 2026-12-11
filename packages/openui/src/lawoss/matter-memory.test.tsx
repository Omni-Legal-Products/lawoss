import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createParser } from "@openuidev/react-lang";
import { OpenUIView, openUILibrary } from "../runtime";
import { OPENUI_CATALOG } from "../catalog";
import { MatterMemory } from "./matter-memory";
import { MATTER_MEMORY_CATALOG, MatterMemoryOverviewSchema } from "./matter-memory-schema";
import fixture from "./matter-memory.fixture.json";

test("the catalog template parses and the overview survives the actual OpenUI runtime", () => {
  expect(OPENUI_CATALOG.templates.matterMemory).toBe(MATTER_MEMORY_CATALOG);
  const parsed = createParser(openUILibrary.toJSONSchema()).parse(MATTER_MEMORY_CATALOG.program);
  expect(parsed.meta.errors).toEqual([]);
  expect(parsed.queryStatements).toHaveLength(1);
  expect(parsed.mutationStatements).toEqual([]);
  const html = renderToStaticMarkup(<OpenUIView program={`root = MatterMemoryOverview(${JSON.stringify([fixture])})`} />);
  expect(html).toContain('class="lw-mem"');
  expect(html).toContain("Pamäť spisu");
  expect(html).toContain("2026-014 Novák proti Stavby Horec");
});

test("records are grouped by type with history, source file and human verification", () => {
  const html = renderToStaticMarkup(<MatterMemory rows={[fixture]} />);
  for (const heading of ["Stav veci", "Rozhodnutia", "Otvorené otázky", "Úlohy", "Strany a subjekty", "Lehoty v pamäti", "Posledné zmeny", "Protokol pamäte (BRAIN.md)"]) expect(html).toContain(heading);
  expect(html).toContain("História zmien (3)");
  expect(html).toContain("memory/R-001-");
  expect(html).toContain("Overené človekom 2026-12-05");
  expect(html).toContain("Nespracované vstupy (VSTUPY.md)");
  expect(html).toContain("IN-005");
  // Hotová úloha nie je otvorená a jej lehota nie je v prehľade lehôt.
  expect(html).toMatch(/Otvorené úlohy<\/dt><dd>2</);
  expect(html).not.toContain("<time>2026-12-05</time><div>");
});

test("client and office memory stay labelled apart from the case", () => {
  const html = renderToStaticMarkup(<MatterMemory rows={[fixture]} />);
  expect(html).toContain("Pamäť klienta");
  expect(html).toContain('data-scope="client"');
  expect(html).toContain("Pamäť kancelárie");
  expect(html).toContain("Nie sú obsahom tohto spisu");
  expect(html).toMatch(/Záznamy spisu<\/dt><dd>7</);
});

test("an incomplete read and overdue deadlines are explicit; Czech cases get Czech labels", () => {
  const data = structuredClone(fixture);
  data.complete = false;
  data.problems = ["Q-002-x.md: Chýba povinné pole: description"];
  data.generatedAt = "2026-12-18T08:00:00.000Z";
  const html = renderToStaticMarkup(<MatterMemory rows={[data]} />);
  expect(html).toContain("Neúplné čítanie");
  expect(html).toContain('role="alert"');
  expect(html).toContain("po lehote");
  const cz = renderToStaticMarkup(<MatterMemory rows={[{ ...fixture, language: "cz" }]} />);
  expect(cz).toContain("Paměť spisu");
  expect(cz).toContain("Lhůty v paměti");
});

test("invalid or oversized data is refused and memory text is escaped", () => {
  expect(renderToStaticMarkup(<MatterMemory rows={[]} />)).toContain('role="alert"');
  expect(renderToStaticMarkup(<MatterMemory rows={[{ version: 1 }]} />)).not.toContain('class="lw-mem"');
  expect(MatterMemoryOverviewSchema.safeParse({ ...fixture, records: Array(301).fill(fixture.records[0]) }).success).toBe(false);
  const data = structuredClone(fixture);
  data.records[0].truth = '<img src=x onerror="alert(1)">';
  const html = renderToStaticMarkup(<MatterMemory rows={[data]} />);
  expect(html).toContain("&lt;img");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<a ");
});
