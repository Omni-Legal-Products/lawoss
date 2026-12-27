import { expect, test } from "bun:test";
import { getNumfmtParseValueFilter, IUniverInstanceService, Univer, UniverInstanceType } from "@univerjs/core";
import { AfterSpaceCommand, DocAutoFormatService, DocSelectionManagerService, QuickListCommand, UniverDocsPlugin } from "@univerjs/preset-sheets-core";
import { plainCellText } from "../src/lawoss/domains/artifacts/plain-cells";

const firstFebruary2025 = 45689; // poradové číslo dňa v Exceli

// Patch @univerjs/core: numfmt inak číta dátum s bodkami po americky a 01.02.2025 sa uloží ako 2. január.
test("dátum s bodkami začína dňom", () => {
  for (const [text, z] of [["01.02.2025", "dd.mm.yyyy"], ["1.2.2025", "d.m.yyyy"], ["1. 2. 2025", "d. m. yyyy"], ["1.2.25", "d.m.yy"]]) {
    expect(getNumfmtParseValueFilter(text)).toEqual({ v: firstFebruary2025, z });
  }
  expect(getNumfmtParseValueFilter("13.02.2025")).toEqual({ v: firstFebruary2025 + 12, z: "dd.mm.yyyy" });
  expect(getNumfmtParseValueFilter("30.2.2025")).toBeNull();
});

test("ostatné zápisy sa čítajú ako doteraz", () => {
  expect(getNumfmtParseValueFilter("02/01/2025")).toEqual({ v: firstFebruary2025, z: "mm/dd/yyyy" });
  expect(getNumfmtParseValueFilter("2025-02-01")).toEqual({ v: firstFebruary2025, z: "yyyy-mm-dd" });
  expect(getNumfmtParseValueFilter("12.5")).toEqual({ v: 12.5 });
  expect(getNumfmtParseValueFilter("12.5%")).toEqual({ v: 0.125, z: "0.00%" });
  expect(getNumfmtParseValueFilter("1,234.50")?.v).toBe(1234.5);
  for (const text of ["1. splátka", "12.5.1", "5 Cdo 12/2025"]) expect(getNumfmtParseValueFilter(text)).toBeNull();
});

// Inak by „1. 2.“ bol 2. január, „12,5 %“ 125 % a „0,125“ číslo 125.
test("dátum bez roka a číslo s desatinnou čiarkou ostanú textom", () => {
  for (const text of ["1. 2.", "1. 2", "1. 2. 14:30", "12,5 %", "8,05 %", "0,125", "966,09", "3 087,27"]) expect(getNumfmtParseValueFilter(text)).toBeNull();
});

test("text v bunke sa po medzere nezmení na zoznam", () => {
  const univer = new Univer();
  try {
    univer.registerPlugin(UniverDocsPlugin);
    univer.createUnit(UniverInstanceType.UNIVER_DOC, { id: "bunka", documentStyle: {}, body: { dataStream: "1. \r\n", paragraphs: [{ startIndex: 3 }] } });
    const injector = univer.__getInjector();
    injector.get(IUniverInstanceService).setCurrentUnitForType("bunka");
    injector.get(DocSelectionManagerService).__TEST_ONLY_setCurrentSelection({ unitId: "bunka", subUnitId: "bunka" });
    injector.get(DocSelectionManagerService).__TEST_ONLY_add([{ startOffset: 3, endOffset: 3, collapsed: true, isActive: true }]);
    injector.add([DocAutoFormatService]);
    const service = injector.get(DocAutoFormatService);
    // Rovnaké pravidlo, aké registruje Univer: „1.“ a medzera založia zoznam.
    service.registerAutoFormat({ id: AfterSpaceCommand.id, match: () => true, getMutations: () => [{ id: QuickListCommand.id }] });
    expect(service.onAutoFormat(AfterSpaceCommand.id, null)).toEqual([{ id: QuickListCommand.id }]);
    service.registerAutoFormat(plainCellText);
    expect(service.onAutoFormat(AfterSpaceCommand.id, null)).toEqual([]);
  } finally {
    univer.dispose();
  }
});
