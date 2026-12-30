// Návrh č. 99: stav riadku z odpovede registra. Uložené odpovede majú tvar, aký vracajú doplnky z lawoss-marketplace
// (vytvorené ich vlastnými funkciami 30. 12. 2026); firma, osoby a čísla sú vymyslené.
import { expect, test } from "bun:test";
import {
  CompanyCheckInputSchema,
  czInsolvency,
  czSubject,
  czVat,
  normalizeIco,
  skDisqualification,
  skInsolvency,
  skOwner,
  skRevenue,
  skSubject,
  skTaxes,
  UNVERIFIED_REASONS,
  type CompanyRow,
  type RegistryReply,
} from "@legalwork/types/lawoss-company-check";
import registers from "./fixtures/lawoss-company-registers.json";

const TODAY = "2026-12-30";
const ICO = "99999994";
const answer = (value: unknown): RegistryReply => ({ ok: true, value });
const codes = (row: CompanyRow) => row.facts.map((fact) => fact.code);
const orsr = (subject: Record<string, unknown>, rest: Record<string, unknown> = {}) => answer({ ...registers.orsr, ...rest, subject: { ...registers.orsr.subject, ...subject } });
const event = (type: string, date = "2024-05-01T00:00:00") => ({ type, date, text: type, od: date, current: true });
const ban = (reply: RegistryReply, name = "Ing. Ján Vzorový", details?: RegistryReply[]) => [{ name, reply, details }];

const everyRow = (reply: RegistryReply): CompanyRow[] => {
  const sk = skSubject(reply, TODAY);
  const cz = czSubject(reply, reply);
  return [sk.company, sk.acting, cz.company, cz.acting, skTaxes(reply, reply), skInsolvency(reply, ICO), skDisqualification(ban(reply)), skOwner(reply), skRevenue(reply), czVat(reply)];
};

test("vypnutý register, chyba, vypršaný čas ani chýbajúci kľúč nikdy nedajú výsledok", () => {
  for (const reason of UNVERIFIED_REASONS) {
    for (const row of everyRow({ ok: false, reason })) expect({ id: row.id, state: row.state, reason: row.reason }).toEqual({ id: row.id, state: "unverified", reason });
  }
});

test("neznáma alebo prázdna odpoveď je neoverená, nie bez nálezu", () => {
  for (const value of [null, "", "ok", 0, [], {}, { ok: true }, { ok: false, code: "X" }, { count: 0 }, { isDebtor: false }, { status: "no_match" }, { found: 1 }, { reliability: "?" }, { ok: true, ico: ICO, count: 0, exactMatches: [] }]) {
    for (const row of everyRow(answer(value))) expect({ value, id: row.id, state: row.state }).toEqual({ value, id: row.id, state: "unverified" });
  }
});

test("ORSR: zapísaná firma je informácia, konateľ do šiestich mesiacov je na overenie", () => {
  const { company, acting, name, seat, people } = skSubject(answer(registers.orsr), TODAY);
  expect(company.state).toBe("info");
  expect(codes(company)).toEqual(["registered", "equity"]);
  expect({ name, seat, people }).toEqual({ name: "Ukážková stavebná, s. r. o.", seat: "Vzorová 1, 81101 Bratislava", people: ["Ing. Ján Vzorový", "Mgr. Eva Ukážková"] });
  expect(acting.state).toBe("verify");
  expect(acting.facts[0]).toEqual({ code: "acting_recent", values: { name: "Mgr. Eva Ukážková", from: "2026-10-02" } });
  expect(codes(acting)).toEqual(["acting_recent", "acting_person", "acting_rule"]);
  // Presne šesť mesiacov už nie je „krátko“; koniec mesiaca nepreskočí do ďalšieho.
  expect(skSubject(answer(registers.orsr), "2027-04-02").acting.state).toBe("info");
  expect(skSubject(answer(registers.orsr), "2027-04-01").acting.state).toBe("verify");
});

test("ORSR: výmaz a prebiehajúci konkurz sú nález, likvidácia a skončené konanie na overenie", () => {
  const state = (subject: Record<string, unknown>) => { const { company } = skSubject(orsr(subject), TODAY); return [company.state, ...codes(company).filter((code) => code !== "equity")]; };
  expect(state({ terminated: true, terminationDate: "2024-05-01T00:00:00", nameCurrent: null })).toEqual(["finding", "deleted"]);
  expect(state({ legalStatusEvents: [event("KonkurzZaciatok")] })).toEqual(["finding", "registered", "insolvency_noted"]);
  expect(state({ legalStatusEvents: [event("RestrukturalizaciaZaciatok"), event("RestrukturalizaciaKoniec")] })).toEqual(["verify", "registered", "insolvency_noted_ended"]);
  expect(state({ inLiquidation: true, legalStatusEvents: [event("LikvidaciaZaciatok")] })).toEqual(["verify", "registered", "liquidation"]);
  expect(state({ inLiquidation: true, legalStatusEvents: [event("LikvidaciaZaciatok"), event("LikvidaciaKoniec")] })).toEqual(["info", "registered"]);
});

test("ORSR: v likvidácii je prvý likvidátor a jeho pravidlo konania, nie pravidlo konateľa", () => {
  const rest = {
    stakeholders: { current: [{ type: "spoločník", typeCode: "Spolocnik", name: "Ján Vzorový" }, { type: "likvidátor", typeCode: "Likvidator", name: "Peter Skúšobný", functionCreationDate: "2024-05-01T00:00:00" }] },
    actingRules: { statutory: [{ current: true, text: "Koná konateľ samostatne." }], proxy: [], liquidator: [{ current: true, text: "Koná likvidátor samostatne." }] },
  };
  const { acting } = skSubject(orsr({ inLiquidation: true, legalStatusEvents: [event("LikvidaciaZaciatok")] }, rest), "2027-06-30");
  expect(acting.state).toBe("verify");
  expect(acting.facts[0]).toEqual({ code: "acting_person", values: { role: "likvidátor", name: "Peter Skúšobný", from: "2024-05-01" } });
  expect(acting.facts.at(-1)).toEqual({ code: "acting_rule", values: { text: "Koná likvidátor samostatne." } });
  // Bez likvidácie sa historický likvidátor neukáže a platí pravidlo konateľa.
  expect(codes(skSubject(orsr({}, rest), "2027-06-30").acting)).toEqual(["acting_person", "acting_person", "acting_rule"]);
  // Likvidátor bez zapísaného štatutára nie je „bez štatutárneho orgánu“; neznámy likvidátor nezobrazí pravidlo konateľa.
  expect(codes(skSubject(orsr({ inLiquidation: true }, { ...rest, statutoryBody: { current: [] } }), TODAY).acting)).toEqual(["acting_person", "acting_rule"]);
  expect(codes(skSubject(orsr({ inLiquidation: true }, { ...rest, stakeholders: { current: [] }, actingRules: { statutory: rest.actingRules.statutory } }), "2027-06-30").acting)).toEqual(["acting_person", "acting_person"]);
});

test("ORSR: nenájdená firma, viac zápisov, bez štatutára a záloha registra", () => {
  expect(skSubject(answer(registers.orsrNotFound), TODAY)).toMatchObject({ company: { state: "verify" }, acting: { state: "unverified" }, people: null });
  expect(skSubject(answer({ error_code: "NOT_FOUND", error: "Subjekt nema validny fileReference." }), TODAY).company.state).toBe("unverified");
  expect(skSubject(answer(registers.orsrAmbiguous), TODAY)).toMatchObject({ company: { state: "verify", facts: [{ code: "several_records" }] }, people: null });
  expect(skSubject(orsr({}, { statutoryBody: { current: [] } }), TODAY).acting).toEqual({ id: "acting", state: "verify", facts: [{ code: "acting_nobody" }] });
  expect(skSubject(orsr({}, { source: "backup", data_as_of: "2026-10-01", warning: "Register neodpovedá" }), TODAY)).toMatchObject({ company: { state: "unverified", reason: "stale" }, acting: { state: "unverified", reason: "stale" } });
});

test("Dane: dlžník je nález s adresou a dátumom zoznamu", () => {
  const row = skTaxes(answer(registers.fsDebtor), answer(registers.fsVat));
  expect(row.state).toBe("finding");
  expect(row.facts[0]).toEqual({ code: "tax_debtor", values: { amount: 14_200, name: "Ukážková stavebná, s. r. o.", address: "Vzorová 1, 81101, Bratislava", date: "2026-12-15" } });
  // Dlh v zozname je nález, aj keď druhý zoznam neodpovedal.
  expect(skTaxes(answer(registers.fsDebtor), { ok: false, reason: "timeout" }).state).toBe("finding");
});

test("Dane: bez nálezu len pri dvoch úplných odpovediach", () => {
  expect(skTaxes(answer(registers.fsNotDebtor), answer(registers.fsVat))).toEqual({ id: "taxes", state: "clear", facts: [{ code: "tax_not_debtor", values: { date: "2026-12-15" } }, { code: "vat_payer" }] });
  expect(skTaxes(answer(registers.fsNotDebtor), answer(registers.fsVatGrounds)).state).toBe("verify");
  expect(skTaxes(answer(registers.fsNotDebtor), answer(registers.fsVatRemoved))).toMatchObject({ state: "verify", facts: [{}, { code: "vat_removed", values: { date: "2025-10-01" } }] });
  expect(skTaxes(answer(registers.fsNotDebtor), { ok: false, reason: "timeout" })).toMatchObject({ state: "unverified", reason: "timeout" });
  const cut = { ...registers.fsNotDebtor, validity: { ...registers.fsNotDebtor.validity, truncated: true } };
  expect(skTaxes(answer(cut), answer(registers.fsVat))).toMatchObject({ state: "unverified", reason: "incomplete" });
});

test("Konkurz: úplná nula, prebiehajúce, skončené a neúplná odpoveď", () => {
  expect(skInsolvency(answer(registers.ruZero), ICO)).toEqual({ id: "insolvency", state: "clear", facts: [{ code: "proceeding_none" }] });
  expect(skInsolvency(answer(registers.ruOpen), ICO)).toMatchObject({ state: "finding", facts: [{ code: "proceeding_open", values: { mark: "1K/1/2026", date: "2026-05-12" } }] });
  expect(skInsolvency(answer(registers.ruClosed), ICO).state).toBe("verify");
  expect(skInsolvency(answer(registers.ruTruncated), ICO)).toMatchObject({ state: "unverified", reason: "incomplete" });
  // Odpoveď k inej firme sa nepoužije.
  expect(skInsolvency(answer(registers.ruZero), "99999998").state).toBe("unverified");
});

test("Zákaz funkcie: zhoda mena je vždy len na overenie", () => {
  expect(skDisqualification(ban(answer(registers.disqNone)))).toEqual({ id: "disqualification", state: "clear", facts: [{ code: "ban_none", values: { names: "Ing. Ján Vzorový" } }] });
  expect(skDisqualification(ban(answer(registers.disqMatch), "Ing. Ján Vzorový", [answer(registers.disqDetail)]))).toEqual({
    id: "disqualification", state: "verify", facts: [{ code: "ban_match", values: { name: "Ing. Ján Vzorový", from: "2025-02-01", to: "2028-02-01" } }] });
  expect(skDisqualification(ban(answer(registers.disqSimilar), "Jana Vzor"))).toMatchObject({ state: "verify", facts: [{ code: "ban_similar" }] });
  expect(skDisqualification(ban(answer(registers.disqTruncated)))).toMatchObject({ state: "unverified", reason: "incomplete" });
  expect(skDisqualification(null)).toMatchObject({ state: "unverified", reason: "no_name" });
  // Jedna neoverená osoba stačí, aby riadok nebol „bez nálezu“.
  const mixed = skDisqualification([...ban(answer(registers.disqNone)), ...ban({ ok: false, reason: "timeout" }, "Mgr. Eva Ukážková")]);
  expect(mixed).toMatchObject({ state: "unverified", reason: "timeout", facts: [{ code: "ban_none" }, { code: "ban_unchecked", values: { names: "Mgr. Eva Ukážková" } }] });
});

test("Konečný užívateľ a tržby sú informácia", () => {
  expect(skOwner(answer(registers.rpvs))).toMatchObject({ state: "info", facts: [{ code: "owner_person", values: { name: "Ján Vzorový" } }] });
  expect(skOwner({ ok: false, reason: "not_found" })).toMatchObject({ state: "info", facts: [{ code: "owner_not_listed" }] });
  expect(skOwner(answer({ ...registers.rpvs, incompleteCollections: ["KonecniUzivateliaVyhod"] }))).toMatchObject({ state: "unverified", reason: "incomplete" });
  expect(skRevenue(answer(registers.ruz)).series).toEqual([{ year: 2022, value: 410_000 }, { year: 2024, value: 880_000 }, { year: 2025, value: 640_000 }]);
  expect(skRevenue(answer({ found: false, ico: ICO }))).toEqual({ id: "revenue", state: "info", facts: [{ code: "revenue_none" }] });
});

test("Česko: ARES, ADIS a neoverená insolvence", () => {
  const { company, acting, name, seat } = czSubject(answer(registers.ares), answer(registers.aresStatutaries));
  expect({ name, seat, state: company.state }).toEqual({ name: "Ukázková stavební s.r.o.", seat: "Vzorová 1, 11000 Praha 1", state: "info" });
  expect(acting.facts).toEqual([{ code: "acting_person", values: { role: "jednatel", name: "Ing. Jan Vzorový" } }, { code: "acting_person", values: { role: "jednatel", name: "Holding Ukázka a.s." } }]);
  expect(czSubject(answer({ ...registers.ares, datumZaniku: "2025-01-01" }), answer(null)).company.state).toBe("finding");
  expect(czSubject(answer({ ...registers.ares, obchodniJmeno: "Ukázková s.r.o. v likvidaci" }), answer(null)).company.state).toBe("verify");
  expect(czSubject(answer(registers.aresNone), answer(null)).company).toMatchObject({ state: "verify", facts: [{ code: "not_registered" }] });
  expect(czVat(answer(registers.adis)).state).toBe("clear");
  expect(czVat(answer({ ...registers.adis, reliability: "ANO", unreliable_since: "2024-03-01" }))).toMatchObject({ state: "finding", facts: [{ values: { date: "2024-03-01" } }] });
  expect(czVat(answer(registers.adisNone))).toMatchObject({ state: "info" });
  expect(czInsolvency()).toMatchObject({ state: "unverified", reason: "no_source" });
});

test("vstup: IČO alebo názov, nie oboje", () => {
  expect(normalizeIco("99 999 994")).toBe("99999994");
  expect(normalizeIco("1234567")).toBe("01234567");
  expect(normalizeIco("12a")).toBeNull();
  expect(CompanyCheckInputSchema.safeParse({ country: "sk" }).success).toBe(false);
  expect(CompanyCheckInputSchema.safeParse({ country: "sk", ico: "99999994", name: "Ukážková" }).success).toBe(false);
  expect(CompanyCheckInputSchema.safeParse({ country: "sk", name: "Ukážková" }).success).toBe(true);
});
