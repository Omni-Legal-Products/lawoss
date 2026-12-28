import { CellValueType, InterceptorEffectEnum, isDefaultFormat, isTextFormat, LocaleType, type IUniverConfig, numfmt, type Univer } from "@univerjs/core";
import { AFTER_CELL_EDIT, AfterSpaceCommand, BEFORE_CELL_EDIT, InterceptCellContentPriority, INTERCEPTOR_POINT, SheetInterceptorService, SheetsNumfmtCellContentController } from "@univerjs/preset-sheets-core";
import enUS from "@univerjs/preset-sheets-core/locales/en-US";
import skSK from "@univerjs/preset-sheets-core/locales/sk-SK";
import type { Language } from "@/i18n";

/**
 * Bunka tabuľky je obyčajný text. Univer by z napísaného „1. 2. 2025“ alebo „a) text“ spravil zoznam
 * a celý zošit by sa potom nedal uložiť. Pravidlo s vyššou prioritou necháva text tak, ako ho advokát napísal.
 */
export const plainCellText = { id: AfterSpaceCommand.id, match: () => true, getMutations: () => [], priority: 1 };

/** Univer má slovenský preklad, český nie. Čeština ostáva pri angličtine, čísla má po česky. */
export const workbookLocale = (language: Language): Pick<IUniverConfig, "locale" | "locales"> => language === "sk"
  ? { locale: LocaleType.SK_SK, locales: { [LocaleType.SK_SK]: skSK } }
  : { locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: enUS } };

/**
 * Čísla v bunkách s desatinnou čiarkou (3 087,27), aj v bunkách bez formátu a pri úprave bunky.
 * Uložená hodnota sa nemení: úprava začína celým číslom, nie skráteným zobrazením.
 */
export function showDecimalComma(univer: Univer, language: Language) {
  if (language !== "sk" && language !== "cs") return;
  const injector = univer.__getInjector();
  injector.get(SheetsNumfmtCellContentController).setNumfmtLocal(language);
  const general = (value: number) => numfmt.format("General", value, { locale: language });
  const cells = injector.get(SheetInterceptorService);
  cells.intercept(INTERCEPTOR_POINT.CELL_CONTENT, {
    effect: InterceptorEffectEnum.Value,
    priority: InterceptCellContentPriority.DATA_VALIDATION - 1,
    handler: (cell, _location, next) => next(cell && typeof cell.v === "number" && !Number.isInteger(cell.v) && (cell.t ?? CellValueType.NUMBER) === CellValueType.NUMBER
      ? { ...cell, v: general(cell.v) }
      : cell),
  });
  cells.writeCellInterceptor.intercept(BEFORE_CELL_EDIT, {
    priority: 1,
    handler: (value, location, next) => {
      const cell = next(value);
      const raw = location.worksheet.getCellRaw(location.row, location.col)?.v;
      if (!cell || typeof raw !== "number") return cell;
      return { ...cell, v: editableNumber(String(cell.v === general(raw) ? raw : cell.v)) };
    },
  });
  // „1 250,50“ v bunke s formátom € ostane v eurách, medzera inak zmení formát bunky.
  cells.writeCellInterceptor.intercept(AFTER_CELL_EDIT, {
    priority: 1,
    handler: (value, location, next) => {
      const text = value?.p?.body?.dataStream.replace(/\r\n$/, "") ?? value?.v;
      const pattern = location.workbook.getStyles().get(location.worksheet.getCellRaw(location.row, location.col)?.s)?.n?.pattern;
      if (!value || typeof text !== "string" || isDefaultFormat(pattern) || isTextFormat(pattern) || !groupedNumber.test(text)) return next(value);
      return next({ ...value, p: undefined, v: text.replace(/\s/g, "") });
    },
  });
}

const groupedNumber = /^\s*[-+]?\d{1,3}(?:\s\d{3})+,\d+\s*$/;
/** Dlhšie číslo by sa s čiarkou neprečítalo späť presne, ostane preto s bodkou. */
const editableNumber = (text: string) => /^-?\d+\.\d+%?$/.test(text) && text.replace(/\D/g, "").length <= 15 ? text.replace(".", ",") : text;
