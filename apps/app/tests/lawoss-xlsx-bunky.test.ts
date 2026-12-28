import { expect, test } from "bun:test";
import { getNumfmtParseValueFilter, IUniverInstanceService, Univer, UniverInstanceType, type Workbook } from "@univerjs/core";
import { AFTER_CELL_EDIT, AfterSpaceCommand, BEFORE_CELL_EDIT, DocAutoFormatService, DocSelectionManagerService, QuickListCommand, SheetInterceptorService, UniverDocsPlugin, UniverSheetsNumfmtPlugin, UniverSheetsPlugin } from "@univerjs/preset-sheets-core";
import { plainCellText, showDecimalComma, workbookLocale } from "../src/lawoss/domains/artifacts/plain-cells";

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

// Inak by „1. 2.“ bol 2. január.
test("dátum bez roka a zápis, ktorý nie je suma, ostanú textom", () => {
  for (const text of ["1. 2.", "1. 2", "1. 2. 14:30", "35 123 456", "0905 123 456", "811 01", "1,5,2", "§ 12,5", "1,5 roka", "12 34,5", "1234567890123456,5"]) expect(getNumfmtParseValueFilter(text)).toBeNull();
});

// Inak by „12,5 %“ bolo 125 %, „0,125“ číslo 125 a „966,09“ by ostalo textom, ktorý sa nesčíta.
test("číslo s desatinnou čiarkou je číslo", () => {
  for (const [text, v] of [["966,09", 966.09], ["-966,09", -966.09], ["0,125", 0.125], ["1,234", 1.234], ["1234,5", 1234.5]] as const) expect(getNumfmtParseValueFilter(text)).toEqual({ v });
  for (const text of ["3 087,27", "3\u00a0087,27", "3\u202f087,27"]) expect(getNumfmtParseValueFilter(text)).toEqual({ v: 3087.27, z: "#,##0.00" });
  expect(getNumfmtParseValueFilter("1 234 567,5")).toEqual({ v: 1234567.5, z: "#,##0.0" });
  expect(getNumfmtParseValueFilter("12,5 %")).toEqual({ v: 0.125, z: "0.0%" });
  expect(getNumfmtParseValueFilter("8,05%")).toEqual({ v: 0.0805, z: "0.00%" });
  expect(getNumfmtParseValueFilter("1 200,00 €")).toEqual({ v: 1200, z: '#,##0.00 "€"' });
  expect(getNumfmtParseValueFilter("3 087 €")).toEqual({ v: 3087, z: '#,##0 "€"' });
  expect(getNumfmtParseValueFilter("12,5 Kč")).toEqual({ v: 12.5, z: '#,##0.0 "Kč"' });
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

test("číslo sa ukáže s čiarkou, pri úprave je celé a formát € ostane", () => {
  const univer = new Univer(workbookLocale("sk"));
  try {
    univer.registerPlugin(UniverSheetsPlugin);
    univer.registerPlugin(UniverSheetsNumfmtPlugin);
    univer.createUnit(UniverInstanceType.UNIVER_SHEET, { id: "sumy", styles: { eur: { n: { pattern: '#,##0.00 "€"' } } }, sheetOrder: ["h"], sheets: { h: { id: "h", cellData: { 0: { 0: { v: 0.123456789012, t: 2 }, 1: { v: 3087.27, t: 2, s: "eur" }, 2: { v: 5, t: 2 }, 3: { v: "1.5 roka", t: 1 } } } } } });
    showDecimalComma(univer, "sk");
    const model = univer.__getInjector().get(IUniverInstanceService).getUnit<Workbook>("sumy", UniverInstanceType.UNIVER_SHEET)!;
    const worksheet = model.getActiveSheet()!;
    const shown = [0, 1, 2, 3].map((col) => worksheet.getCell(0, col)?.v);
    expect(shown).toEqual(["0,123456789", "3\u00a0087,27 €", 5, "1.5 roka"]);
    const write = univer.__getInjector().get(SheetInterceptorService).writeCellInterceptor;
    const location = (col: number) => ({ unitId: "sumy", subUnitId: "h", workbook: model, worksheet, row: 0, col, origin: worksheet.getCellRaw(0, col) });
    const edited = (col: number) => write.fetchThroughInterceptors(BEFORE_CELL_EDIT)(worksheet.getCell(0, col), location(col))?.v;
    expect(edited(0)).toBe("0,123456789012");
    const typed = (col: number, v: string) => write.fetchThroughInterceptors(AFTER_CELL_EDIT)({ v }, location(col))?.v;
    expect(typed(1, "1 250,50")).toBe("1250,50");
    expect(typed(0, "1 250,50")).toBe("1 250,50");
    expect(typed(1, "1 250 strán")).toBe("1 250 strán");
  } finally {
    univer.dispose();
  }
});
