// Návrh č. 98: výpočet úroku z omeškania SK a CZ. Slovenské sumy sú výstupy pluginu `kalkulacky` (nástroj urok_z_omeskania, 30. 12. 2026).
import { expect, test } from "bun:test";
import {
  BUNDLED_KEY_RATES,
  LateInterestInputSchema,
  lateInterest,
  lateInterestClaim,
  lateInterestOptions,
  type LateInterestClaim,
  type LateInterestResult,
} from "@legalwork/types/lawoss-late-interest";

type Calculated = Extract<LateInterestResult, { ok: true }>;
const sk = (claim: Partial<LateInterestClaim> = {}): LateInterestClaim =>
  ({ jurisdiction: "sk", relation: "commercial", method: "variable", principal: 12_480, currency: "EUR", due: "2026-03-31", until: "2026-12-30", ...claim });
const cz = (claim: Partial<LateInterestClaim> = {}): LateInterestClaim => sk({ jurisdiction: "cz", method: "fixed", currency: "CZK", principal: 100_000, ...claim });
function calculated(claim: LateInterestClaim, rates = BUNDLED_KEY_RATES): Calculated {
  const result = lateInterest(claim, rates);
  if (!result.ok) throw new Error(result.reason);
  return result;
}
const reason = (claim: LateInterestClaim) => { const result = lateInterest(claim, BUNDLED_KEY_RATES); return result.ok ? "ok" : result.reason; };

/** splatnosť, do, istina, vzťah, sadzba, úrok, začiatok a sadzba posledného úseku */
const PLUGIN: ReadonlyArray<readonly [string, string, number, "commercial" | "civil", "variable" | "fixed", number, string, number]> = [
  ["2026-03-31", "2026-12-30", 12480, "commercial", "variable", 966.55, "2026-07-01", 10.4],
  ["2026-03-31", "2026-12-30", 12480, "commercial", "fixed", 1044.59, "2026-04-01", 11.15],
  ["2026-03-31", "2026-12-30", 12480, "civil", "fixed", 669.85, "2026-04-01", 7.15],
  ["2023-12-31", "2024-12-31", 10000, "commercial", "variable", 1240.82, "2024-07-01", 12.25],
  ["2023-12-31", "2024-12-31", 10000, "commercial", "fixed", 1353.7, "2024-01-01", 13.5],
  ["2023-12-31", "2024-12-31", 10000, "civil", "fixed", 952.6, "2024-01-01", 9.5],
  ["2014-12-31", "2026-10-01", 99999.99, "commercial", "variable", 106112.18, "2026-07-01", 10.4],
  ["2014-12-31", "2026-10-01", 99999.99, "commercial", "fixed", 106418.07, "2015-01-01", 9.05],
  ["2014-12-31", "2026-10-01", 99999.99, "civil", "fixed", 59382.46, "2015-01-01", 5.05],
  ["2016-02-28", "2016-02-29", 0.01, "commercial", "variable", 0, "2016-02-29", 8.05],
  ["2016-02-28", "2016-02-29", 0.01, "commercial", "fixed", 0, "2016-02-29", 9.05],
  ["2016-02-28", "2016-02-29", 0.01, "civil", "fixed", 0, "2016-02-29", 5.05],
  ["2022-06-30", "2023-01-01", 7777.77, "commercial", "variable", 315.91, "2023-01-01", 10.5],
  ["2022-06-30", "2023-01-01", 7777.77, "commercial", "fixed", 354.79, "2022-07-01", 9],
  ["2022-06-30", "2023-01-01", 7777.77, "civil", "fixed", 197.11, "2022-07-01", 5],
  ["2022-01-11", "2023-06-14", 54230.2, "commercial", "variable", 6781.75, "2023-01-01", 10.5],
  ["2026-09-09", "2026-09-11", 38407.45, "commercial", "variable", 21.89, "2026-09-10", 10.4],
  ["2017-05-26", "2025-10-08", 6892.31, "commercial", "variable", 5293.04, "2025-07-01", 10.15],
  ["2015-06-04", "2019-04-10", 15028.39, "commercial", "variable", 4639.28, "2019-01-01", 8],
  ["2021-10-04", "2023-11-04", 29834.64, "commercial", "variable", 5761.36, "2023-07-01", 12],
  ["2021-12-17", "2024-06-28", 45471.48, "commercial", "variable", 11698.63, "2024-01-01", 12.5],
  ["2025-12-23", "2026-03-06", 48044.25, "commercial", "variable", 975.3, "2026-01-01", 10.15],
  ["2024-01-09", "2025-03-19", 36716.72, "commercial", "variable", 5317.59, "2025-01-01", 11.15],
  ["2020-04-12", "2021-05-31", 82748.57, "commercial", "variable", 7508.58, "2021-01-01", 8],
  ["2018-04-08", "2023-03-04", 59291.6, "commercial", "variable", 23530.64, "2023-01-01", 10.5],
  ["2026-02-12", "2026-08-19", 50402.39, "commercial", "variable", 2652.27, "2026-07-01", 10.4],
  ["2017-02-13", "2019-07-01", 34068.37, "commercial", "variable", 6481.39, "2019-07-01", 8],
  ["2022-07-27", "2026-06-06", 91183.83, "commercial", "variable", 38404.13, "2026-01-01", 10.15],
  ["2019-03-08", "2021-04-11", 61191.84, "commercial", "variable", 10260.11, "2021-01-01", 8],
  ["2022-02-27", "2025-09-13", 58557.53, "commercial", "variable", 22256.51, "2025-07-01", 10.15],
  ["2016-02-22", "2018-06-22", 6389.09, "commercial", "variable", 1192.83, "2018-01-01", 8],
  ["2016-11-19", "2022-10-22", 58168.77, "commercial", "variable", 27576.78, "2022-07-01", 8],
  ["2023-02-17", "2024-09-22", 67864.73, "commercial", "variable", 12845.03, "2024-07-01", 12.25],
  ["2017-07-02", "2020-07-02", 46718.04, "commercial", "variable", 11222.57, "2020-07-01", 8],
  ["2016-01-09", "2023-10-31", 74370.29, "commercial", "variable", 48430.65, "2023-07-01", 12],
  ["2025-02-16", "2025-12-19", 13092.96, "commercial", "variable", 1162.19, "2025-07-01", 10.15],
  ["2025-10-20", "2026-04-16", 87706.56, "commercial", "variable", 4341.35, "2026-01-01", 10.15],
  ["2026-03-30", "2026-04-02", 84934.1, "commercial", "variable", 70.86, "2026-03-31", 10.15],
  ["2024-03-20", "2026-03-19", 92541.61, "commercial", "variable", 20806.52, "2026-01-01", 10.15],
  ["2015-02-11", "2017-01-31", 31684.53, "commercial", "variable", 5022, "2017-01-01", 8],
  ["2023-09-28", "2024-01-04", 15170.53, "commercial", "variable", 489.61, "2024-01-01", 12.5],
  ["2019-10-24", "2020-02-05", 21792.27, "commercial", "variable", 496.74, "2020-01-01", 8],
  ["2016-02-27", "2020-05-02", 33344.6, "commercial", "variable", 11158.29, "2020-01-01", 8],
  ["2017-11-29", "2023-12-16", 98564.48, "commercial", "variable", 50747.21, "2023-07-01", 12],
  ["2016-04-03", "2019-03-20", 99626.05, "commercial", "variable", 23616.56, "2019-01-01", 8],
];

test("slovenské výpočty sa zhodujú s pluginom kalkulacky", () => {
  for (const [due, until, principal, relation, method, total, from, rate] of PLUGIN) {
    const result = calculated(sk({ due, until, principal, relation, method }));
    const last = result.segments.at(-1);
    expect([due, until, principal, method, result.total, last?.from, last?.rate]).toEqual([due, until, principal, method, total, from, rate]);
  }
});

test("polročná sadzba sa mení 1. januára a 1. júla, pevná a občianska nie", () => {
  const variable = calculated(sk());
  expect(variable.segments).toEqual([
    { from: "2026-04-01", to: "2026-06-30", days: 91, rate: 10.15, base: { rate: 2.15, day: "2026-01-01" }, amount: 315.81 },
    { from: "2026-07-01", to: "2026-12-30", days: 183, rate: 10.4, base: { rate: 2.4, day: "2026-07-01" }, amount: 650.74 },
  ]);
  expect([variable.total, variable.lumpSum, variable.unconfirmed, variable.warnings]).toEqual([966.55, { amount: 40, currency: "EUR" }, [], []]);
  expect(lateInterestOptions(sk()).map((option) => calculated(option).total)).toEqual([966.55, 1044.59, 669.85]);
  expect(calculated(sk({ relation: "civil", method: "fixed" })).lumpSum).toBeNull();
});

test("zvýšenie ECB od 23. 12. 2026 platí pre pevnú sadzbu od toho dňa a pre polročnú od 1. 1. 2027", () => {
  const rate = (due: string, claim: Partial<LateInterestClaim>) => calculated(sk({ due, until: "2026-12-31", ...claim })).segments[0]?.rate;
  expect(rate("2026-12-21", { relation: "civil", method: "fixed" })).toBe(7.65);
  expect(rate("2026-12-22", { relation: "civil", method: "fixed" })).toBe(7.9);
  const january = calculated(sk({ principal: 1000, due: "2026-12-27", until: "2027-01-31" }));
  expect(january.segments.map((segment) => segment.rate)).toEqual([10.4, 10.9]);
  // Tabuľka je overená do 30. 12. 2026, sadzba k 1. 1. 2027 preto ešte nie je istá.
  expect(january.unconfirmed).toEqual(["2027-01-01"]);
  const confirmed = { ...BUNDLED_KEY_RATES, ecb: { ...BUNDLED_KEY_RATES.ecb, confirmedUntil: "2027-01-02" } };
  expect(calculated(sk({ due: "2026-12-27", until: "2027-01-31" }), confirmed).unconfirmed).toEqual([]);
});

test("ďalší deň sa ráta sadzbou, ktorá platí po dni výpočtu", () => {
  expect(calculated(sk()).perDay).toEqual({ amount: 3.56, to: "2026-12-31" });
  expect(calculated(sk({ until: "2026-06-30" })).perDay).toEqual({ amount: 3.56, to: "2026-12-31" });
  expect(calculated(sk({ until: "2026-06-29" })).perDay).toEqual({ amount: 3.47, to: "2026-06-30" });
  expect(calculated(sk({ until: "2026-12-31" })).perDay).toEqual({ amount: null, to: "2027-06-30" });
  expect(calculated(sk({ method: "fixed" })).perDay).toEqual({ amount: 3.81, to: null });
});

test("česká sadzba sa určí k prvému dňu polroka, v ktorom omeškanie nastalo, a nemení sa", () => {
  const result = calculated(cz());
  expect(result.segments).toEqual([{ from: "2026-04-01", to: "2026-12-30", days: 274, rate: 11.5, base: { rate: 3.5, day: "2026-01-01" }, amount: 8632.88 }]);
  expect(result.lumpSum).toEqual({ amount: 1200, currency: "CZK" });
  expect(calculated(cz({ relation: "civil" })).lumpSum).toBeNull();
  // Splatnosť 30. 6.: omeškanie nastalo 1. 7., rozhoduje už druhý polrok.
  expect(calculated(cz({ due: "2026-06-29" })).segments[0]?.rate).toBe(11.5);
  expect(calculated(cz({ due: "2026-06-30" })).segments[0]?.rate).toBe(11.75);
  expect(lateInterestOptions(cz())).toEqual([]);
});

test("priestupný rok má 366 dní pri delení 365", () => {
  const result = calculated(cz({ due: "2023-12-31", until: "2024-12-31", principal: 36_500, method: "agreed", agreedRate: 10 }));
  expect([result.days, result.total]).toEqual([366, 3660]);
});

test("mimo pokrytého obdobia radšej nepočíta", () => {
  expect(reason(sk({ due: "2014-12-31", until: "2015-01-01" }))).toBe("ok");
  expect(reason(sk({ due: "2014-12-30" }))).toBe("before_coverage");
  expect(reason(cz({ due: "2013-12-31" }))).toBe("ok");
  expect(reason(cz({ due: "2013-12-30" }))).toBe("before_coverage");
  expect(reason(sk({ due: "2027-06-29", until: "2027-06-30" }))).toBe("ok");
  expect(reason(sk({ due: "2027-06-30", until: "2027-07-31" }))).toBe("after_coverage");
  expect(reason(sk({ obligationDate: "2013-01-31" }))).toBe("old_obligation");
  expect(reason(sk({ due: "2026-12-30", until: "2026-12-30" }))).toBe("not_due");
  expect(calculated(sk({ until: "2027-07-01" })).warnings).toEqual(["new_civil_code"]);
});

test("dohodnutá sadzba nad zákonnou upozorní na strop pre spotrebiteľa", () => {
  const agreed = (agreedRate: number) => calculated(sk({ method: "agreed", agreedRate }));
  expect(agreed(7.15).warnings).toEqual([]);
  expect(agreed(18.25).warnings).toEqual(["above_consumer_cap"]);
  expect(agreed(18.25).segments).toEqual([{ from: "2026-04-01", to: "2026-12-30", days: 274, rate: 18.25, base: null, amount: 1709.76 }]);
});

test("vstup agenta: predvolené hodnoty a odmietnutie nezmyslov", () => {
  const base = { jurisdiction: "sk", relation: "commercial", principal: 100, due: "2026-03-31" } as const;
  expect(lateInterestClaim(base, "2026-12-30")).toMatchObject({ currency: "EUR", until: "2026-12-30", method: "variable" });
  expect(lateInterestClaim({ ...base, relation: "civil", method: "variable" }, "2026-12-30").method).toBe("fixed");
  expect(lateInterestClaim({ ...base, jurisdiction: "cz", method: "variable" }, "2026-12-30")).toMatchObject({ currency: "CZK", method: "fixed" });
  expect(LateInterestInputSchema.safeParse(base).success).toBe(true);
  for (const bad of [{ due: "2026-02-30" }, { due: "31. 3. 2026" }, { principal: 0 }, { method: "agreed" }, { note: "x" }]) expect(LateInterestInputSchema.safeParse({ ...base, ...bad }).success).toBe(false);
});
