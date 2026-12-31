import { z } from "zod";
import { isIsoDay } from "./lawoss-source-citation.js";

/**
 * LAWOSS (návrh č. 98): zákonný úrok z omeškania SK a CZ z jednej pohľadávky.
 *
 * Tú istú funkciu volá nástroj agenta aj karta v chate, preto nemôžu ukázať rôzne sumy. Model nič nepočíta.
 * Slovenské výsledky sa musia zhodovať s pluginom `kalkulacky` (lawoss-marketplace), stráži to test so sumami z pluginu.
 */
export const LATE_INTEREST_TOOL = "lawoss_late_interest";

export type KeyRate = { from: string; rate: number };
/** `confirmedUntil`: posledný deň, pre ktorý je tabuľka overená na oficiálnom zdroji. */
export type KeyRateTable = { entries: KeyRate[]; confirmedUntil: string };
export type KeyRates = { ecb: KeyRateTable; cnb: KeyRateTable };

const entries = (rows: ReadonlyArray<readonly [string, number]>): KeyRate[] => rows.map(([from, rate]) => ({ from, rate }));

/** ECB: hlavné refinančné operácie (§ 17 ods. 1 zákona č. 659/2007 Z. z.). ČNB: dvojtýždňová repo sadzba. Overené 30. 12. 2026. */
export const BUNDLED_KEY_RATES: KeyRates = {
  ecb: {
    confirmedUntil: "2026-12-30",
    entries: entries([
      ["2014-09-10", 0.05], ["2016-03-16", 0], ["2022-07-27", 0.5], ["2022-09-14", 1.25], ["2022-11-02", 2], ["2022-12-21", 2.5],
      ["2023-02-08", 3], ["2023-03-22", 3.5], ["2023-05-10", 3.75], ["2023-06-21", 4], ["2023-08-02", 4.25], ["2023-09-20", 4.5],
      ["2024-06-12", 4.25], ["2024-09-18", 3.65], ["2024-10-23", 3.4], ["2024-12-18", 3.15], ["2025-02-05", 2.9], ["2025-03-12", 2.65],
      ["2025-04-23", 2.4], ["2025-06-11", 2.15], ["2026-06-17", 2.4], ["2026-09-16", 2.65], ["2026-12-23", 2.9],
    ]),
  },
  cnb: {
    confirmedUntil: "2026-12-30",
    entries: entries([
      ["2012-11-02", 0.05], ["2017-08-04", 0.25], ["2017-11-03", 0.5], ["2018-02-02", 0.75], ["2018-06-28", 1], ["2018-08-03", 1.25],
      ["2018-09-27", 1.5], ["2018-11-02", 1.75], ["2019-05-03", 2], ["2020-02-07", 2.25], ["2020-03-17", 1.75], ["2020-03-27", 1],
      ["2020-05-11", 0.25], ["2021-06-24", 0.5], ["2021-08-06", 0.75], ["2021-10-01", 1.5], ["2021-11-05", 2.75], ["2021-12-23", 3.75],
      ["2022-02-04", 4.5], ["2022-04-01", 5], ["2022-05-06", 5.75], ["2022-06-23", 7], ["2023-12-22", 6.75], ["2024-02-09", 6.25],
      ["2024-03-21", 5.75], ["2024-05-03", 5.25], ["2024-06-28", 4.75], ["2024-08-02", 4.5], ["2024-09-26", 4.25], ["2024-11-08", 4],
      ["2025-02-07", 3.75], ["2025-05-09", 3.5], ["2026-06-19", 3.75], ["2026-11-06", 4],
    ]),
  },
};

const day = z.string().refine(isIsoDay, "Use a calendar day as YYYY-MM-DD.");
const rateTable = z.object({ confirmedUntil: day, entries: z.array(z.object({ from: day, rate: z.number().min(-1).max(30) })).min(1).max(500) });
export const KeyRatesSchema = z.object({ ecb: rateTable, cnb: rateTable });

const MAX_PRINCIPAL = 1_000_000_000_000;
export const LateInterestInputSchema = z.object({
  jurisdiction: z.enum(["sk", "cz"]).describe("Law governing the debt: sk or cz."),
  relation: z.enum(["commercial", "civil"]).describe("sk: commercial (Obchodný zákonník) or civil (Občiansky zákonník, includes consumers). cz: commercial means both parties are entrepreneurs, otherwise civil."),
  principal: z.number().min(0.01).max(MAX_PRINCIPAL).describe("Unpaid principal without interest."),
  currency: z.enum(["EUR", "CZK"]).optional().describe("Defaults to EUR for sk and CZK for cz."),
  due: day.describe("Due date (splatnosť). Interest runs from the following day. If the lawyer gives the first day of default instead (úrok od 1. 7., v omeškaní od 1. 7., úrok od 1. 7. do dnes), enter the day before it, here 30 June."),
  until: day.optional().describe("Last day counted; defaults to today."),
  method: z.enum(["variable", "fixed", "agreed"]).optional().describe("Only for sk commercial: variable = statutory half-year rate (default), fixed = the creditor's alternative. agreed = contractual rate, any relation."),
  agreedRate: z.number().min(0).max(1000).optional().describe("Contractual rate in % per year, only with method agreed."),
  obligationDate: day.optional().describe("Day the obligation arose, when known; matters only for old Slovak obligations."),
}).strict().refine((input) => input.method !== "agreed" || input.agreedRate !== undefined, { message: "method agreed needs agreedRate.", path: ["agreedRate"] });
export type LateInterestInput = z.infer<typeof LateInterestInputSchema>;

export type LateInterestMethod = "variable" | "fixed" | "agreed";
export type LateInterestClaim = Omit<LateInterestInput, "currency" | "until" | "method"> & { currency: "EUR" | "CZK"; until: string; method: LateInterestMethod };

/** Pevná sadzba je pri občianskom vzťahu a v českom práve jediná; polročná a voľba veriteľa sú len v slovenskom obchodnom. */
export function lateInterestClaim(input: LateInterestInput, today: string): LateInterestClaim {
  const choice = input.jurisdiction === "sk" && input.relation === "commercial";
  return {
    ...input,
    currency: input.currency ?? (input.jurisdiction === "sk" ? "EUR" : "CZK"),
    until: input.until ?? today,
    method: input.method === "agreed" ? "agreed" : choice ? input.method ?? "variable" : "fixed",
  };
}

export type LateInterestRule = "sk_variable" | "sk_fixed" | "sk_civil" | "cz_statutory" | "sk_agreed" | "cz_agreed";
export type LateInterestSegment = { from: string; to: string; days: number; rate: number; base: { rate: number; day: string } | null; amount: number };
export type LateInterestFailure = "not_due" | "before_coverage" | "old_obligation" | "after_coverage" | "no_rate";
export type LateInterestResult =
  | {
      ok: true;
      rule: LateInterestRule;
      margin: number | null;
      from: string;
      until: string;
      days: number;
      total: number;
      segments: LateInterestSegment[];
      /** Úrok za každý deň po `until`. `to`: posledný deň, kým sa sadzba nezmení. `amount` je `null`, keď sadzba na ďalší polrok nie je overená. */
      perDay: { amount: number | null; to: string | null };
      /** Paušálna náhrada nákladov, samostatný nárok mimo úroku. */
      lumpSum: { amount: number; currency: "EUR" | "CZK" } | null;
      /** Rozhodné dni, pre ktoré tabuľka sadzieb nie je overená; výsledok je predbežný. */
      unconfirmed: string[];
      confirmedUntil: string | null;
      warnings: Array<"new_civil_code" | "above_consumer_cap">;
    }
  | { ok: false; reason: LateInterestFailure };

const DAY_MS = 86_400_000;
const time = (value: string): number => Date.parse(`${value}T00:00:00Z`);
const addDays = (value: string, days: number): string => new Date(time(value) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => Math.round((time(to) - time(from)) / DAY_MS) + 1;
const halfYearStart = (value: string): string => `${value.slice(0, 4)}-${value.slice(5, 7) < "07" ? "01" : "07"}-01`;
const halfYearEnd = (value: string): string => `${value.slice(0, 4)}-${value.slice(5, 7) < "07" ? "06-30" : "12-31"}`;

function rateAt(table: KeyRateTable, value: string): number | null {
  let found: number | null = null;
  for (const entry of table.entries) if (entry.from <= value) found = entry.rate;
  return found;
}

/** Celočíselne: centy × desaťtisíciny percenta × dni; zaokrúhľuje sa až súčet, polovica nahor. */
const DENOMINATOR = 365n * 1_000_000n;
const weight = (principal: number, rate: number, days: number): bigint =>
  BigInt(Math.round(principal * 100)) * BigInt(Math.round(rate * 10_000)) * BigInt(days);
const money = (value: bigint): number => Number((value * 2n + DENOMINATOR) / (DENOMINATOR * 2n)) / 100;
const sumRate = (base: number, margin: number): number => Math.round((base + margin) * 10_000) / 10_000;

const RULES = {
  sk_variable: { margin: 8, bank: "ecb" },
  sk_fixed: { margin: 9, bank: "ecb" },
  sk_civil: { margin: 5, bank: "ecb" },
  cz_statutory: { margin: 8, bank: "cnb" },
} as const;

/** Prvý deň omeškania, od ktorého pravidlá platia, a deň, od ktorého ich nahradí nová úprava. */
const COVERAGE = { sk: { from: "2015-01-01", before: "2027-07-01" }, cz: { from: "2014-01-01", before: null } } as const;
const SK_OBLIGATION_FROM = "2013-02-01";

function ruleOf(claim: LateInterestClaim): LateInterestRule {
  if (claim.method === "agreed") return claim.jurisdiction === "sk" ? "sk_agreed" : "cz_agreed";
  if (claim.jurisdiction === "cz") return "cz_statutory";
  if (claim.relation === "civil") return "sk_civil";
  return claim.method === "fixed" ? "sk_fixed" : "sk_variable";
}

export function lateInterest(claim: LateInterestClaim, rates: KeyRates): LateInterestResult {
  const from = addDays(claim.due, 1);
  const coverage = COVERAGE[claim.jurisdiction];
  if (claim.until < from) return { ok: false, reason: "not_due" };
  if (from < coverage.from) return { ok: false, reason: "before_coverage" };
  if (coverage.before && from >= coverage.before) return { ok: false, reason: "after_coverage" };
  if (claim.jurisdiction === "sk" && claim.obligationDate && claim.obligationDate < SK_OBLIGATION_FROM) return { ok: false, reason: "old_obligation" };

  const rule = ruleOf(claim);
  const parts: Array<{ from: string; to: string; rate: number; base: LateInterestSegment["base"] }> = [];
  let margin: number | null = null;
  let table: KeyRateTable | null = null;
  if (rule === "sk_agreed" || rule === "cz_agreed") {
    parts.push({ from, to: claim.until, rate: claim.agreedRate ?? 0, base: null });
  } else {
    const definition = RULES[rule];
    margin = definition.margin;
    table = rates[definition.bank];
    // Česká sadzba sa určí k prvému dňu polroka, v ktorom omeškanie nastalo, a potom sa nemení.
    for (let start = from; start <= claim.until;) {
      const to = rule === "sk_variable" && halfYearEnd(start) < claim.until ? halfYearEnd(start) : claim.until;
      const decisive = rule === "sk_variable" || rule === "cz_statutory" ? halfYearStart(start) : start;
      const base = rateAt(table, decisive);
      if (base === null) return { ok: false, reason: "no_rate" };
      parts.push({ from: start, to, rate: sumRate(base, margin), base: { rate: base, day: decisive } });
      start = addDays(to, 1);
    }
  }

  const segments = parts.map((part) => {
    const days = daysBetween(part.from, part.to);
    return { ...part, days, amount: money(weight(claim.principal, part.rate, days)) };
  });
  const last = segments[segments.length - 1];
  const next = addDays(claim.until, 1);
  const nextDecisive = halfYearStart(next);
  const nextBase = table && nextDecisive <= table.confirmedUntil ? rateAt(table, nextDecisive) : null;
  const perDay = rule !== "sk_variable" || last.base?.day === nextDecisive
    ? { amount: money(weight(claim.principal, last.rate, 1)), to: rule === "sk_variable" ? halfYearEnd(next) : null }
    : { amount: nextBase === null || margin === null ? null : money(weight(claim.principal, sumRate(nextBase, margin), 1)), to: halfYearEnd(next) };
  const warnings: Extract<LateInterestResult, { ok: true }>["warnings"] = [];
  if (coverage.before && claim.until >= coverage.before) warnings.push("new_civil_code");
  if (rule === "sk_agreed") {
    const cap = rateAt(rates.ecb, from);
    if (cap !== null && last.rate > sumRate(cap, RULES.sk_civil.margin)) warnings.push("above_consumer_cap");
  }
  return {
    ok: true,
    rule,
    margin,
    from,
    until: claim.until,
    days: daysBetween(from, claim.until),
    total: money(segments.reduce((sum, segment) => sum + weight(claim.principal, segment.rate, segment.days), 0n)),
    segments,
    perDay,
    lumpSum: claim.relation !== "commercial" ? null : claim.jurisdiction === "sk" ? { amount: 40, currency: "EUR" } : { amount: 1200, currency: "CZK" },
    unconfirmed: table ? segments.flatMap((segment) => segment.base && segment.base.day > table.confirmedUntil ? [segment.base.day] : []) : [],
    confirmedUntil: table?.confirmedUntil ?? null,
    warnings,
  };
}

/** Ustanovenia, z ktorých výpočet vychádza, s doslovným citátom na kontrolu v úradnom texte. Sú to názvy a texty predpisov, preto sa neprekladajú. */
export type LateInterestSource = { label: string; act: string; provision: string; quote: string };
const SOURCE = {
  obz_agreed: { label: "§ 369 ods. 1 Obchodného zákonníka", act: "sk/513/1991", provision: "369", quote: "úroky z omeškania vo výške dohodnutej v zmluve" },
  obz_statutory: { label: "§ 369 ods. 2 Obchodného zákonníka", act: "sk/513/1991", provision: "369", quote: "úroky z omeškania v sadzbe, ktorú ustanoví vláda Slovenskej republiky nariadením" },
  sk_variable: { label: "§ 1 ods. 1 nar. vl. č. 21/2013 Z. z.", act: "sk/21/2013", provision: "1", quote: "platnej k prvému dňu príslušného kalendárneho polroka omeškania zvýšenej o osem percentuálnych bodov" },
  sk_fixed: { label: "§ 1 ods. 2 nar. vl. č. 21/2013 Z. z.", act: "sk/21/2013", provision: "1", quote: "platnej k prvému dňu omeškania zvýšenej o deväť percentuálnych bodov" },
  sk_lump_sum: { label: "§ 2 nar. vl. č. 21/2013 Z. z.", act: "sk/21/2013", provision: "2", quote: "40 eur jednorazovo bez ohľadu na dĺžku omeškania" },
  oz: { label: "§ 517 ods. 2 Občianskeho zákonníka", act: "sk/40/1964", provision: "517", quote: "má veriteľ právo požadovať od dlžníka popri plnení úroky z omeškania" },
  sk_civil: { label: "§ 3 nar. vl. č. 87/1995 Z. z.", act: "sk/87/1995", provision: "3", quote: "o päť percentuálnych bodov vyššia ako základná úroková sadzba Európskej centrálnej banky" },
  cz_code: { label: "§ 1970 občanského zákoníku", act: "cz/89/2012", provision: "1970", quote: "neujednají-li strany výši úroku z prodlení, považuje se za ujednanou výše takto stanovená" },
  cz_statutory: { label: "§ 2 odst. 1 nař. vl. č. 351/2013 Sb.", act: "cz/351/2013", provision: "2", quote: "pro první den kalendářního pololetí, v němž došlo k prodlení, zvýšené o 8 procentních bodů" },
  cz_lump_sum: { label: "§ 3 nař. vl. č. 351/2013 Sb.", act: "cz/351/2013", provision: "3", quote: "minimální výše nákladů spojených s uplatněním každé pohledávky 1 200 Kč" },
} satisfies Record<string, LateInterestSource>;
const RULE_SOURCES: Record<LateInterestRule, LateInterestSource[]> = {
  sk_variable: [SOURCE.obz_statutory, SOURCE.sk_variable],
  sk_fixed: [SOURCE.obz_statutory, SOURCE.sk_fixed],
  sk_civil: [SOURCE.oz, SOURCE.sk_civil],
  cz_statutory: [SOURCE.cz_code, SOURCE.cz_statutory],
  sk_agreed: [SOURCE.obz_agreed],
  cz_agreed: [SOURCE.cz_code],
};
export const lumpSumSource = (claim: LateInterestClaim): LateInterestSource => claim.jurisdiction === "sk" ? SOURCE.sk_lump_sum : SOURCE.cz_lump_sum;
/** Dohodnutá sadzba mimo obchodného vzťahu nemá v § 369 ObZ oporu. */
export const lateInterestSources = (claim: LateInterestClaim, rule: LateInterestRule): LateInterestSource[] =>
  rule === "sk_agreed" && claim.relation === "civil" ? [SOURCE.oz] : RULE_SOURCES[rule];

/** Možnosti na porovnanie: v slovenskom práve tri zákonné sadzby, v českom je zákonná sadzba jediná. */
export function lateInterestOptions(claim: LateInterestClaim): LateInterestClaim[] {
  if (claim.jurisdiction === "cz") return [];
  return [
    { ...claim, relation: "commercial", method: "variable" },
    { ...claim, relation: "commercial", method: "fixed" },
    { ...claim, relation: "civil", method: "fixed" },
  ];
}

/** Výstup nástroja: karta číta len `claim`, model dostane hotové čísla. */
export const LateInterestClaimSchema = z.object({
  jurisdiction: z.enum(["sk", "cz"]),
  relation: z.enum(["commercial", "civil"]),
  principal: z.number().min(0.01).max(MAX_PRINCIPAL),
  currency: z.enum(["EUR", "CZK"]),
  due: day,
  until: day,
  method: z.enum(["variable", "fixed", "agreed"]),
  agreedRate: z.number().min(0).max(1000).optional(),
  obligationDate: day.optional(),
});
