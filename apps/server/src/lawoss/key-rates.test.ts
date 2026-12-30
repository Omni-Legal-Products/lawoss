// Návrh č. 98: obnova sadzieb ECB a ČNB. Vzorky majú tvar skutočných odpovedí z 30. 12. 2026.
import { expect, test } from "bun:test";
import { KeyRateService, cnbTable, ecbTable } from "./key-rates.js";
import { BUNDLED_KEY_RATES } from "./source-citation-runtime.js";

const { ecb, cnb } = BUNDLED_KEY_RATES;
const HOUR = 60 * 60 * 1000;
const START = Date.parse("2027-01-04T08:00:00Z");
const ecbCsv = (rows: Array<[string, string]>) =>
  ["KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE", ...rows.map(([day, rate]) => `FM.D.U2.EUR.4F.KR.MRR_FR.LEV,D,U2,EUR,4F,KR,MRR_FR,LEV,${day},${rate}`)].join("\n");
const cnbText = (extra: string[] = []) =>
  ["PLATNA_OD|CNB_REPO_SAZBA_V_%", "19951208|11,30", ...cnb.entries.map((entry) => `${entry.from.replaceAll("-", "")}|${entry.rate.toFixed(2).replace(".", ",")}`), ...extra].join("\r\n");
const goodEcb = ecbCsv([["2026-12-30", "2.9"], ["2026-12-31", "2.9"], ["2027-01-01", "2.9"], ["2027-01-04", "3.15"]]);

test("ECB: dopíše len zmenu sadzby a posledný deň radu", () => {
  const table = ecbTable(goodEcb, ecb);
  expect(table.confirmedUntil).toBe("2027-01-04");
  expect(table.entries.slice(ecb.entries.length)).toEqual([{ from: "2027-01-04", rate: 3.15 }]);
});

test("ECB: odpoveď, ktorá nenadväzuje alebo nemá hodnoty, sa odmietne", () => {
  for (const csv of ["", "<html>", ecbCsv([]), ecbCsv([["2026-12-30", "2.65"]]), ecbCsv([["2027-01-01", "2.9"]]), ecbCsv([["2026-12-30", "2.9"], ["2026-12-31", ""]]), ecbCsv([["2026-12-30", "2.9"], ["2026-12-31", "290"]])]) {
    expect(() => ecbTable(csv, ecb)).toThrow();
  }
});

test("ČNB: súbor musí obsahovať známe sadzby, staršie ako tabuľka sa vynechajú", () => {
  const table = cnbTable(cnbText(["20270205|4,25"]), cnb, "2027-02-06");
  expect(table).toEqual({ entries: [...cnb.entries, { from: "2027-02-05", rate: 4.25 }], confirmedUntil: "2027-02-06" });
  expect(() => cnbTable(cnbText().replace("20261106|4,00", "20261106|3,75"), cnb, "2027-02-06")).toThrow();
  expect(() => cnbTable("<html></html>\n<body>", cnb, "2027-02-06")).toThrow();
});

function service(respond: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  let now = START;
  const rates = new KeyRateService(async (url) => { urls.push(url); return respond(url); }, () => now);
  return { rates, urls, wait: (ms: number) => { now += ms; } };
}

test("obnoví najviac raz denne, súbežné volania čakajú na jednu obnovu", async () => {
  const { rates, urls, wait } = service((url) => new Response(url.includes("ecb") ? goodEcb : cnbText()));
  const [first, second] = await Promise.all([rates.current(), rates.current()]);
  expect(second).toBe(first);
  expect([first.ecb.confirmedUntil, first.cnb.confirmedUntil]).toEqual(["2027-01-04", "2027-01-04"]);
  expect(urls).toHaveLength(2);
  expect(urls[0]).toEndWith("startPeriod=2026-12-30");
  wait(23 * HOUR);
  expect(await rates.current()).toBe(first);
  expect(urls).toHaveLength(2);
  wait(2 * HOUR);
  await rates.current();
  expect(urls[2]).toEndWith("startPeriod=2027-01-04");
});

test("výpadok nechá poslednú overenú tabuľku a skúsi to znova po desiatich minútach", async () => {
  let down = true;
  const { rates, urls, wait } = service((url) => {
    if (url.includes("cnb")) return new Response(cnbText());
    if (down) throw new TypeError("offline");
    return new Response(goodEcb);
  });
  const offline = await rates.current();
  expect(offline.ecb).toEqual(ecb);
  expect(offline.cnb.confirmedUntil).toBe("2027-01-04");
  wait(5 * 60_000);
  await rates.current();
  expect(urls).toHaveLength(2);
  down = false;
  wait(6 * 60_000);
  expect((await rates.current()).ecb.confirmedUntil).toBe("2027-01-04");
});

test("chybový stav a priveľká odpoveď sa nepoužijú", async () => {
  const huge = service((url) => new Response(url.includes("ecb") ? "x".repeat(600 * 1024) : "nope", { status: url.includes("ecb") ? 200 : 503 }));
  expect(await huge.rates.current()).toEqual(BUNDLED_KEY_RATES);
});
