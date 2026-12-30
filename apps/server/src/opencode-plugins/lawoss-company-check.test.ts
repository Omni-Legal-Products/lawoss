import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { CompanyCheckSchema, CompanyChoiceSchema } from "@legalwork/types/lawoss-company-check";
import registers from "../../../app/tests/fixtures/lawoss-company-registers.json" with { type: "json" };
import { registryCaller, registryValue, type RegistryResult } from "./lawoss-registry-calls.js";
import { companyCheck, companyOutput, type RegistryCall } from "./lawoss-view-tools.js";

const NOW = new Date("2026-12-30T15:20:00Z");
const ICO = "99999994";
const ANSWERS: Record<string, unknown> = {
  orsr: registers.orsr, debtor: registers.fsDebtor, vat: registers.fsVat, insolvency: registers.ruZero, ban: registers.disqNone, owner: registers.rpvs, revenue: registers.ruz,
  ares: registers.ares, aresPeople: registers.aresStatutaries, adis: registers.adis,
};
function registry(overrides: Record<string, RegistryResult> = {}) {
  const calls: Array<{ registry: string; input: Record<string, unknown> }> = [];
  const call: RegistryCall = async (name, input) => { calls.push({ registry: name, input }); return overrides[name] ?? { ok: true, value: ANSWERS[name] }; };
  return { calls, call };
}
const states = (raw: string) => CompanyCheckSchema.parse(JSON.parse(raw)).rows.map((row) => `${row.id}:${row.state}`);

test("slovenská firma: jedno volanie, sedem riadkov, do registra ide len IČO, názov a mená", async () => {
  const { calls, call } = registry();
  const raw = companyOutput(await companyCheck({ country: "sk", ico: "99 999 994" }, call, NOW));
  expect(states(raw)).toEqual(["company:info", "acting:verify", "taxes:finding", "insolvency:clear", "disqualification:clear", "owner:info", "revenue:info"]);
  expect(JSON.parse(raw)).toMatchObject({ ok: true, shown: true, name: "Ukážková stavebná, s. r. o.", counts: { finding: 1, verify: 1, clear: 2, unverified: 0, info: 3 } });
  expect(raw.length).toBeLessThan(4_000);
  expect(calls.find((item) => item.registry === "debtor")?.input).toEqual({ name: "Ukážková stavebná, s. r. o." });
  expect(calls.filter((item) => item.registry === "ban").map((item) => item.input.name)).toEqual(["Ing. Ján Vzorový", "Mgr. Eva Ukážková"]);
});

test("výpadok ORSR nezhodí ostatné registre a mená ostanú neoverené", async () => {
  const { calls, call } = registry({ orsr: { ok: false, reason: "timeout" } });
  const raw = companyOutput(await companyCheck({ country: "sk", ico: ICO }, call, NOW));
  expect(states(raw)).toEqual(["company:unverified", "acting:unverified", "taxes:finding", "insolvency:clear", "disqualification:unverified", "owner:info", "revenue:info"]);
  expect(JSON.parse(raw).unverifiedNote).toContain("do not describe them as clean");
  expect(calls.find((item) => item.registry === "debtor")?.input).toEqual({ ico: ICO });
});

test("odpoveď ORSR k inému číslu sa nepoužije; „nenašlo sa“ je odpoveď len pri RPVS", async () => {
  const other = { ...registers.orsr, subject: { ...registers.orsr.subject, ico: "31333532" } };
  expect(states(companyOutput(await companyCheck({ country: "sk", ico: ICO, rows: ["company"] }, registry({ orsr: { ok: true, value: other } }).call, NOW)))).toEqual(["company:unverified"]);
  const missing: RegistryResult = { ok: false, reason: "not_found" };
  expect(states(companyOutput(await companyCheck({ country: "sk", ico: ICO, rows: ["insolvency", "owner", "revenue"] }, registry({ insolvency: missing, owner: missing, revenue: missing }).call, NOW))))
    .toEqual(["insolvency:unverified", "owner:info", "revenue:unverified"]);
});

test("presná zhoda mena dotiahne obdobie zákazu", async () => {
  const { calls, call } = registry({ ban: { ok: true, value: registers.disqMatch }, banDetail: { ok: true, value: registers.disqDetail } });
  const raw = companyOutput(await companyCheck({ country: "sk", ico: ICO, rows: ["disqualification"] }, call, NOW));
  expect(JSON.parse(raw).rows[0]).toMatchObject({ state: "verify", facts: [{ code: "ban_match", values: { to: "2028-02-01" } }, { code: "ban_match" }] });
  expect(calls.some((item) => item.registry === "debtor")).toBe(false);
});

test("názov s viacerými zhodami dá výber, neplatné IČO sa neposiela", async () => {
  const ambiguous = registry({ orsr: { ok: true, value: registers.orsrAmbiguous } });
  const choice = CompanyChoiceSchema.parse(JSON.parse(companyOutput(await companyCheck({ country: "sk", name: "Ukážková" }, ambiguous.call, NOW))));
  expect(choice.choices).toHaveLength(2);
  expect(ambiguous.calls).toHaveLength(1);
  const invalid = registry();
  expect(JSON.parse(companyOutput(await companyCheck({ country: "sk", ico: "99999995" }, invalid.call, NOW)))).toMatchObject({ ok: false });
  expect(invalid.calls).toEqual([]);
  expect(await companyCheck({ country: "sk", name: "Ukážková" }, registry({ orsr: { ok: true, value: registers.orsrNotFound } }).call, NOW)).toMatchObject({ kind: "refused" });
});

test("česká firma: ARES a ADIS, insolvence ostáva neoverená; hľadanie podľa názvu", async () => {
  expect(states(companyOutput(await companyCheck({ country: "cz", ico: ICO }, registry().call, NOW)))).toEqual(["company:info", "acting:info", "vat:clear", "insolvency:unverified"]);
  const list = "Nalezeno celkem 2, zobrazeno 2:\n\n99999994  Ukázková stavební s.r.o. — Vzorová 1, 11000 Praha 1\n31333532  Ukázková s.r.o. — bez adresy";
  const found = await companyCheck({ country: "cz", name: "Ukázková" }, registry({ aresSearch: { ok: true, value: list } }).call, NOW);
  expect(found).toMatchObject({ kind: "choice", choice: { choices: [{ ico: ICO, name: "Ukázková stavební s.r.o.", note: "Vzorová 1, 11000 Praha 1" }, { ico: "31333532" }] } });
});

type FakeTool = { id: string; execute: (input: unknown, call: ToolContext) => Promise<unknown> };
function engine(servers: Record<string, string>, tools: FakeTool[]) {
  const ctx = { mcp: { list: async () => ({ data: Object.entries(servers).map(([name, status]) => ({ name, status: { status } })) }) }, tool: { list: async () => tools } } as unknown as Plugin.Context;
  const controller = new AbortController();
  const call = { sessionID: "ses_test", signal: controller.signal } as unknown as ToolContext;
  return { ctx, call, controller };
}
const RU = { server: "ru", tool: "ru_get_by_ico" };
const content = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

test("volanie registra: odpoveď, chyba doplnku, zákaz a vypršaný čas", async () => {
  const run = async (execute: FakeTool["execute"], timeout = 1_000) => {
    const { ctx, call } = engine({ ru: "connected" }, [{ id: "ru_ru_get_by_ico", execute }]);
    return (await registryCaller(ctx, call, "/syn", [RU]))(RU, { ico: ICO }, timeout);
  };
  expect(await run(async () => content({ ok: true, count: 0 }))).toEqual({ ok: true, value: { ok: true, count: 0 } });
  expect(await run(async () => content({ ok: false, code: "RU_SOURCE_TIMEOUT" }))).toEqual({ ok: false, reason: "timeout" });
  expect(await run(async () => { throw new Error('{"ok":false,"code":"FS_AUTH"}'); })).toEqual({ ok: false, reason: "no_key" });
  expect(await run(async () => { throw new Error('{"ok":false,"code":"NOT_FOUND"}'); })).toEqual({ ok: false, reason: "not_found" });
  expect(await run(async () => { throw new Error("Unable to execute ru_ru_get_by_ico"); })).toEqual({ ok: false, reason: "not_permitted" });
  // Doplnok, ktorý zrušenie ignoruje, kartu nezdrží.
  expect(await run(() => new Promise(() => {}), 20)).toEqual({ ok: false, reason: "timeout" });
});

test("chýbajúci, vypnutý a neprihlásený doplnok; vlastný konektor s rovnakým nástrojom", async () => {
  const run = async (servers: Record<string, string>, tools: FakeTool[] = []) => {
    const { ctx, call } = engine(servers, tools);
    return (await registryCaller(ctx, call, "/syn", [RU]))(RU, { ico: ICO }, 1_000);
  };
  expect(await run({})).toEqual({ ok: false, reason: "not_installed" });
  expect(await run({ ru: "disabled" })).toEqual({ ok: false, reason: "turned_off" });
  expect(await run({ ru: "needs_auth" })).toEqual({ ok: false, reason: "needs_sign_in" });
  expect(await run({ ru: "failed" })).toEqual({ ok: false, reason: "no_answer" });
  expect(await run({ moje: "connected" }, [{ id: "moje_ru_get_by_ico", execute: async () => content({ ok: true }) }])).toEqual({ ok: true, value: { ok: true } });
});

test("zrušenie odpovede zruší aj overenie; text bez JSON ostane textom", async () => {
  const { ctx, call, controller } = engine({ ru: "connected" }, [{ id: "ru_ru_get_by_ico", execute: () => new Promise(() => {}) }]);
  const pending = (await registryCaller(ctx, call, "/syn", [RU]))(RU, { ico: ICO }, 5_000);
  controller.abort(new Error("stop"));
  await expect(pending).rejects.toThrow("stop");
  expect(registryValue({ content: "Žádný subjekt" })).toBe("Žádný subjekt");
  expect(registryValue({ output: { ok: true } })).toEqual({ ok: true });
});
