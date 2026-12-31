import { afterEach, expect, test } from "bun:test";
import { BUNDLED_KEY_RATES, LateInterestClaimSchema } from "@legalwork/types/lawoss-late-interest";
import { lawossNativePlugin } from "./lawoss-native-test-support.js";
import ViewTools, { lateInterestOutput } from "./lawoss-view-tools.js";

const originalFetch = globalThis.fetch;
const originalUrl = process.env.LEGALWORK_SERVER_URL;
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.LEGALWORK_SERVER_URL; else process.env.LEGALWORK_SERVER_URL = originalUrl;
});
const input = { jurisdiction: "sk", relation: "commercial", principal: 12_480, due: "2026-03-31", until: "2026-12-30" } as const;

test("nástroj vráti hotovú sumu, vstupy pre kartu a ustanovenia", () => {
  const output = JSON.parse(lateInterestOutput(input, BUNDLED_KEY_RATES, "2026-12-30"));
  expect(output).toMatchObject({ ok: true, shown: true, total: 966.55, currency: "EUR", days: 274, rates: [10.15, 10.4], lumpSum: { amount: 40, currency: "EUR" } });
  expect(output.sources).toEqual(["§ 369 ods. 2 Obchodného zákonníka", "§ 1 ods. 1 nar. vl. č. 21/2013 Z. z."]);
  expect(LateInterestClaimSchema.parse(output.claim)).toEqual({ ...input, currency: "EUR", method: "variable" });
  expect(output).not.toHaveProperty("provisional");
});

test("nepokryté obdobie nevráti žiadnu sumu, neoverená sadzba je predbežná", () => {
  const refused = JSON.parse(lateInterestOutput({ ...input, due: "2012-05-01" }, BUNDLED_KEY_RATES, "2026-12-30"));
  expect(refused).toMatchObject({ ok: false, reason: "before_coverage" });
  expect(refused).not.toHaveProperty("total");
  expect(JSON.parse(lateInterestOutput({ ...input, until: "2027-02-01" }, BUNDLED_KEY_RATES, "2027-02-01")).provisional).toContain("2026-12-30");
});

test("sadzby berie zo servera appky, pri výpadku z tabuľky v appke; o spise neposiela nič", async () => {
  process.env.LEGALWORK_SERVER_URL = "http://127.0.0.1:1";
  const urls: string[] = [];
  let status = 200;
  const rates = { ...BUNDLED_KEY_RATES, ecb: { ...BUNDLED_KEY_RATES.ecb, confirmedUntil: "2027-02-01" } };
  const stub = async (url: string | URL | Request) => { urls.push(String(url)); return Response.json(status === 200 ? rates : { error: "x" }, { status }); };
  globalThis.fetch = Object.assign(stub, { preconnect: originalFetch.preconnect });
  const plugin = await lawossNativePlugin(ViewTools, { sessionID: "ses_test" });
  const run = async () => JSON.parse(await plugin.tool.lawoss_late_interest!.execute({ ...input, until: "2027-01-31" }));
  expect(await run()).not.toHaveProperty("provisional");
  status = 503;
  expect((await run()).provisional).toContain("2026-12-30");
  expect(urls.every((url) => url === "http://127.0.0.1:1/lawoss/commentary/key-rates")).toBe(true);
  expect((await plugin.system()).join("\n")).toContain("lawoss_late_interest");
});
