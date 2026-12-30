import { z } from "zod";

/**
 * LAWOSS (návrh č. 99): overenie firmy na jednej karte. Stav riadku určuje výlučne odpoveď registra, nie model.
 *
 * Zásada: „bez nálezu“ (`clear`) vznikne len z úplnej nulovej odpovede, ktorú potvrdil doplnok. Vypnutý register,
 * chyba, vypršaný čas, chýbajúci kľúč aj neúplná odpoveď sú vždy „neoverené“ (`unverified`).
 */
export const COMPANY_CHECK_TOOL = "lawoss_company_check";

export const COMPANY_ROWS = {
  sk: ["company", "acting", "taxes", "insolvency", "disqualification", "owner", "revenue"],
  cz: ["company", "acting", "vat", "insolvency"],
} as const;
const ROW_IDS = ["company", "acting", "taxes", "vat", "insolvency", "disqualification", "owner", "revenue"] as const;
export type CompanyRowId = (typeof ROW_IDS)[number];
export type CompanyCountry = keyof typeof COMPANY_ROWS;

export const COMPANY_ROW_STATES = ["finding", "verify", "clear", "unverified", "info"] as const;
export type CompanyRowState = (typeof COMPANY_ROW_STATES)[number];

/** Prečo riadok nie je overený. */
export const UNVERIFIED_REASONS = [
  "not_installed", "turned_off", "needs_sign_in", "not_permitted", "no_key", "limit", "timeout", "no_answer", "incomplete", "stale", "no_name", "no_source",
] as const;
export type UnverifiedReason = (typeof UNVERIFIED_REASONS)[number];

export const COMPANY_FACTS = [
  "registered", "deleted", "liquidation", "insolvency_noted", "insolvency_noted_ended", "not_registered", "several_records", "equity",
  "acting_person", "acting_recent", "acting_rule", "acting_nobody",
  "tax_debtor", "tax_not_debtor", "vat_payer", "vat_not_payer", "vat_grounds", "vat_removed",
  "vat_unreliable", "vat_reliable", "vat_unregistered",
  "proceeding_open", "proceeding_closed", "proceeding_none",
  "ban_match", "ban_similar", "ban_none", "ban_unchecked",
  "owner_person", "owner_not_listed", "revenue_none", "more",
] as const;
export type CompanyFactCode = (typeof COMPANY_FACTS)[number];

const FactSchema = z.object({ code: z.enum(COMPANY_FACTS), values: z.record(z.string(), z.union([z.string(), z.number()])).optional() });
export type CompanyFact = z.infer<typeof FactSchema>;
const RowSchema = z.object({
  id: z.enum(ROW_IDS),
  state: z.enum(COMPANY_ROW_STATES),
  facts: z.array(FactSchema).max(20),
  reason: z.enum(UNVERIFIED_REASONS).optional(),
  series: z.array(z.object({ year: z.number().int(), value: z.number() })).max(5).optional(),
  link: z.string().url().startsWith("https://").optional(),
});
export type CompanyRow = z.infer<typeof RowSchema>;

export const CompanyCheckSchema = z.object({
  country: z.enum(["sk", "cz"]),
  ico: z.string(),
  name: z.string().nullable(),
  seat: z.string().nullable(),
  checkedAt: z.string(),
  rows: z.array(RowSchema).min(1).max(ROW_IDS.length),
});
export type CompanyCheck = z.infer<typeof CompanyCheckSchema>;

export const CompanyChoiceSchema = z.object({
  country: z.enum(["sk", "cz"]),
  query: z.string(),
  choices: z.array(z.object({ name: z.string(), ico: z.string(), note: z.string().nullable() })).min(1).max(20),
  more: z.boolean(),
});
export type CompanyChoice = z.infer<typeof CompanyChoiceSchema>;

export const CompanyCheckInputSchema = z.object({
  country: z.enum(["sk", "cz"]).describe("Country whose registers to check: sk or cz."),
  ico: z.string().trim().optional().describe("Identification number (IČO), eight digits; seven are allowed for old Czech numbers. Preferred over name."),
  name: z.string().trim().min(3).max(200).optional().describe("Company name, only when the IČO is not known."),
  rows: z.array(z.enum(ROW_IDS)).min(1).max(ROW_IDS.length).optional().describe("Only when the lawyer asks to repeat selected rows; otherwise omit to check everything."),
}).strict().refine((input) => Boolean(input.ico) !== Boolean(input.name), { message: "Give either ico or name.", path: ["ico"] });
export type CompanyCheckInput = z.infer<typeof CompanyCheckInputSchema>;

/** Osem číslic, staré české čísla sa doplnia nulou; inak `null`. */
export function normalizeIco(value: string): string | null {
  const digits = value.replace(/[\s\u00a0]/g, "");
  return /^\d{6,8}$/.test(digits) ? digits.padStart(8, "0") : null;
}

/** Odpoveď jedného nástroja registra: prečítaná hodnota, alebo dôvod, prečo ju appka nemá. */
export type RegistryReply = { ok: true; value: unknown } | { ok: false; reason: UnverifiedReason };

type Values = Record<string, unknown>;
const isRecord = (value: unknown): value is Values => typeof value === "object" && value !== null && !Array.isArray(value);
const records = (value: unknown): Values[] => Array.isArray(value) ? value.filter(isRecord) : [];
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const isoDay = (value: unknown): string | null => {
  const raw = text(value);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const local = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})/.exec(raw);
  return local ? `${local[3]}-${local[2]?.padStart(2, "0")}-${local[1]?.padStart(2, "0")}` : null;
};
const amount = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : Number((text(value) ?? "x").replace(/[\s\u00a0]/g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
};
/** Hodnoty bez prázdnych položiek, aby karta nevypísala „null“. */
function fact(code: CompanyFactCode, values: Record<string, string | number | null | undefined> = {}): CompanyFact {
  const known: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(values)) if (value !== null && value !== undefined && value !== "") known[key] = value;
  return Object.keys(known).length ? { code, values: known } : { code };
}
const unverified = (id: CompanyRowId, reason: UnverifiedReason, facts: CompanyFact[] = []): CompanyRow => ({ id, state: "unverified", facts, reason });
/** Doplnok odpovedal niečím, čo appka nepozná: nikdy z toho nerobí výsledok. */
const unreadable = (id: CompanyRowId): CompanyRow => unverified(id, "no_answer");
const LISTED = 4;
function listed(facts: CompanyFact[]): CompanyFact[] {
  return facts.length <= LISTED ? facts : [...facts.slice(0, LISTED), fact("more", { count: facts.length - LISTED })];
}

export type CompanySubject = {
  company: CompanyRow;
  acting: CompanyRow;
  name: string | null;
  seat: string | null;
  /** Osoby v štatutárnom orgáne; `null`, keď ich appka nepozná. */
  people: string[] | null;
};

const RECENT_MONTHS = 6;
function monthsBefore(today: string, months: number): string {
  const [year = 0, month = 1, day = 1] = today.split("-").map(Number);
  const index = year * 12 + (month - 1) - months;
  const target = { year: Math.floor(index / 12), month: (index % 12) + 1 };
  const last = new Date(Date.UTC(target.year, target.month, 0)).getUTCDate();
  return `${target.year}-${String(target.month).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** ORSR: `orsr_get_company_profile_by_query`. */
export function skSubject(reply: RegistryReply, today: string): CompanySubject {
  const missing = (reason: UnverifiedReason): CompanySubject =>
    ({ company: unverified("company", reason), acting: unverified("acting", reason), name: null, seat: null, people: null });
  if (!reply.ok) return missing(reply.reason);
  const value = reply.value;
  if (!isRecord(value)) return missing("no_answer");
  if (value.error_code === "AMBIGUOUS") return { ...missing("incomplete"), company: { id: "company", state: "verify", facts: [fact("several_records")] } };
  // Doplnok hlási „nenašlo sa“ až po hľadaní vrátane vymazaných. Živnostník či združenie v ORSR nie sú, preto to nie je nález.
  if (value.error_code === "NOT_FOUND" && value.searched_including_terminated === true)
    return { ...missing("no_name"), company: { id: "company", state: "verify", facts: [fact("not_registered")] } };
  const subject = value.subject;
  if (!isRecord(subject) || typeof subject.terminated !== "boolean") return missing("no_answer");

  const name = text(subject.nameCurrent) ?? text(subject.nameLastRegistered);
  const seat = text(subject.addressCurrent) ?? text(subject.addressLastRegistered);
  const events = records(subject.legalStatusEvents).filter((event) => event.current === true)
    .map((event) => ({ type: (text(event.type) ?? "").toLowerCase(), date: isoDay(event.date) }));
  const event = (type: string) => events.find((item) => item.type === type);
  const facts: CompanyFact[] = [];
  const liquidation = !subject.terminated && (event("likvidaciazaciatok") ? !event("likvidaciakoniec") : subject.inLiquidation === true);
  let state: CompanyRowState = "info";
  if (subject.terminated) {
    state = "finding";
    facts.push(fact("deleted", { date: isoDay(subject.terminationDate) }));
  } else {
    facts.push(fact("registered", { from: isoDay(subject.establishmentDate) }));
    for (const kind of ["konkurz", "restrukturalizacia"]) {
      const start = event(`${kind}zaciatok`);
      const end = event(`${kind}koniec`);
      if (!start && !end) continue;
      if (!end) state = "finding"; else if (state === "info") state = "verify";
      facts.push(fact(end ? "insolvency_noted_ended" : "insolvency_noted", { kind, date: (end ?? start)?.date }));
    }
    if (liquidation) {
      if (state === "info") state = "verify";
      facts.push(fact("liquidation", { date: event("likvidaciazaciatok")?.date }));
    }
  }
  const equity = isRecord(value.equity) && isRecord(value.equity.current) ? value.equity.current : null;
  if (equity && amount(equity.value) !== null) facts.push(fact("equity", { amount: amount(equity.value) }));
  const company: CompanyRow = { id: "company", state, facts };

  const body = isRecord(value.statutoryBody) ? value.statutoryBody : null;
  if (!body || !Array.isArray(body.current)) return { company, acting: unreadable("acting"), name, seat, people: null };
  const people = records(body.current).filter((person) => { const end = isoDay(person.functionTerminationDate); return text(person.name) && (!end || end >= today); });
  const names = [...new Set(people.flatMap((person) => text(person.name) ?? []))];
  const limit = monthsBefore(today, RECENT_MONTHS);
  const persons = people.map((person) => {
    const from = isoDay(person.functionCreationDate);
    return fact(from && from > limit ? "acting_recent" : "acting_person", { name: text(person.name), from });
  });
  persons.sort((left, right) => Number(right.code === "acting_recent") - Number(left.code === "acting_recent"));
  // V likvidácii ORSR vedie likvidátora medzi „stakeholders“ a pravidlo konateľa necháva platné; karta ukáže likvidátora prvého.
  const liquidators = liquidation && isRecord(value.stakeholders)
    ? records(value.stakeholders.current).filter((item) => item.typeCode === "Likvidator" && text(item.name))
      .map((item) => fact("acting_person", { role: text(item.type), name: text(item.name), from: isoDay(item.functionCreationDate) })) : [];
  const rules = isRecord(value.actingRules) ? records(liquidation ? value.actingRules.liquidator : value.actingRules.statutory).filter((rule) => rule.current === true) : [];
  const rule = rules.flatMap((item) => text(item.text) ?? [])[0];
  // Vymazaná firma štatutára nemá; samotný výmaz hlási riadok „Spoločnosť“.
  const acting: CompanyRow = names.length || liquidators.length
    ? { id: "acting", state: liquidation || persons.some((person) => person.code === "acting_recent") ? "verify" : "info", facts: [...listed([...liquidators, ...persons]), ...(rule ? [fact("acting_rule", { text: rule.slice(0, 600) })] : [])] }
    : { id: "acting", state: subject.terminated ? "info" : "verify", facts: [fact("acting_nobody")] };

  // Záloha registra pri výpadku: údaje ukáž, stav nepotvrdzuj.
  if (text(value.data_as_of) && (value.backup !== undefined || text(value.warning))) {
    const stale = (row: CompanyRow): CompanyRow => row.state === "finding" ? row : { ...row, state: "unverified", reason: "stale" };
    return { company: stale(company), acting: stale(acting), name, seat, people: names };
  }
  return { company, acting, name, seat, people: names };
}

/** Potvrdená a neskrátená odpoveď zoznamu Finančnej správy. */
const complete = (value: Values): boolean => isRecord(value.validity) && value.validity.sourceValidated === true && value.validity.truncated === false;
function listDate(value: Values): string | null {
  const dates = isRecord(value.validity) && isRecord(value.validity.listUpdateDates) ? Object.values(value.validity.listUpdateDates) : [];
  return dates.map(isoDay).find(Boolean) ?? null;
}

/** Finančná správa: `fs_tax_debtor_check` (podľa názvu) a `fs_vat_status` (podľa IČO). */
export function skTaxes(debtor: RegistryReply, vat: RegistryReply): CompanyRow {
  const id = "taxes";
  const vatFacts: CompanyFact[] = [];
  let vatState: CompanyRowState | null = null;
  if (vat.ok && isRecord(vat.value) && typeof vat.value.isVatPayer === "boolean" && complete(vat.value)) {
    vatState = "clear";
    if (vat.value.cancellationGroundsPublished === true) { vatState = "verify"; vatFacts.push(fact("vat_grounds", { date: isoDay(records(vat.value.cancellationGrounds)[0]?.publicationDate) })); }
    if (vat.value.isDeregistered === true && !vat.value.isVatPayer) { vatState = "verify"; vatFacts.push(fact("vat_removed", { date: isoDay(records(vat.value.deregistered)[0]?.deletionDate) })); }
    if (vatState === "clear") vatFacts.push(fact(vat.value.isVatPayer ? "vat_payer" : "vat_not_payer"));
  }
  if (debtor.ok && isRecord(debtor.value) && debtor.value.isDebtor === true) {
    const record = records(debtor.value.records)[0] ?? {};
    return { id, state: "finding", facts: [fact("tax_debtor", { amount: amount(record.arrearsAmount), name: text(record.name), address: text(record.address), date: listDate(debtor.value) }), ...vatFacts] };
  }
  if (!debtor.ok) return unverified(id, debtor.reason, vatFacts);
  if (!isRecord(debtor.value) || debtor.value.isDebtor !== false) return unverified(id, "no_answer", vatFacts);
  if (!complete(debtor.value)) return unverified(id, "incomplete", vatFacts);
  const facts = [fact("tax_not_debtor", { date: listDate(debtor.value) }), ...vatFacts];
  if (vatState === null) return unverified(id, vat.ok ? "incomplete" : vat.reason, facts);
  return { id, state: vatState, facts };
}

/** Register úpadcov: `ru_get_by_ico`. */
export function skInsolvency(reply: RegistryReply, ico: string): CompanyRow {
  const id = "insolvency";
  if (!reply.ok) return unverified(id, reply.reason);
  const value = reply.value;
  if (!isRecord(value) || value.ok !== true || value.ico !== ico || value.sourceValidated !== true || !Array.isArray(value.exactMatches) || typeof value.count !== "number") return unreadable(id);
  const rows = records(value.exactMatches);
  const facts = (open: boolean) => rows.filter((row) => (row.prebiehajuce === false) !== open)
    .map((row) => fact(open ? "proceeding_open" : "proceeding_closed", { kind: text(row.proceedingType), mark: text(row.spisovaZnacka), status: text(row.stav), date: isoDay(row.stavDatum) }));
  const open = facts(true);
  if (open.length) return { id, state: "finding", facts: listed([...open, ...facts(false)]) };
  if (value.truncated !== false) return unverified(id, "incomplete", listed(facts(false)));
  if (rows.length) return { id, state: "verify", facts: listed(facts(false)) };
  return value.count === 0 ? { id, state: "clear", facts: [fact("proceeding_none")] } : unreadable(id);
}

export type BanCheck = { name: string; reply: RegistryReply; details?: RegistryReply[] };
/** Register diskvalifikácií: `disq_check` pre každého člena orgánu a `disq_get_detail` pri presnej zhode mena. */
export function skDisqualification(checks: BanCheck[] | null): CompanyRow {
  const id = "disqualification";
  if (!checks?.length) return unverified(id, "no_name");
  const matches: CompanyFact[] = [];
  const clear: string[] = [];
  const unchecked: string[] = [];
  let reason: UnverifiedReason = "no_answer";
  for (const { name, reply, details = [] } of checks) {
    const value = reply.ok && isRecord(reply.value) && reply.value.sourceValidated === true ? reply.value : null;
    const found = value ? records(value.matches) : [];
    if (found.length) {
      const exact = found.some((match) => match.matchType === "exact");
      const detail = details.flatMap((item) => item.ok && isRecord(item.value) && item.value.sourceValidated === true ? [item.value] : []);
      const current = detail.find((item) => item.currentlyDisqualified === true) ?? detail[0];
      matches.push(exact ? fact("ban_match", { name, from: isoDay(current?.vylucenieOd), to: isoDay(current?.vylucenieDo) }) : fact("ban_similar", { name, found: text(found[0]?.meno) }));
    } else if (value?.status === "no_match" && value.truncated === false && value.numFound === 0) clear.push(name);
    else { unchecked.push(name); reason = reply.ok ? value?.status === "incomplete" ? "incomplete" : "no_answer" : reply.reason; }
  }
  const missing = unchecked.length ? [fact("ban_unchecked", { names: unchecked.join(", ") })] : [];
  if (matches.length) return { id, state: "verify", facts: [...listed(matches), ...missing] };
  const none = clear.length ? [fact("ban_none", { names: clear.join(", ") })] : [];
  return unchecked.length ? unverified(id, reason, [...none, ...(clear.length ? missing : [])]) : { id, state: "clear", facts: none };
}

/** RPVS: `rpvs_get_partner`. Firma v registri byť nemusí, preto riadok nič nehodnotí. */
export function skOwner(reply: RegistryReply | { ok: false; reason: "not_found" }): CompanyRow {
  const id = "owner";
  if (!reply.ok) return reply.reason === "not_found" ? { id, state: "info", facts: [fact("owner_not_listed")] } : unverified(id, reply.reason);
  const value = reply.value;
  if (!isRecord(value) || !isRecord(value.ubos) || !Array.isArray(value.ubos.current)) return unreadable(id);
  const owners = records(value.ubos.current).flatMap((owner) => text(owner.name) ? [fact("owner_person", { name: text(owner.name), from: isoDay(owner.validFrom) })] : []);
  if (Array.isArray(value.incompleteCollections) && value.incompleteCollections.length) return unverified(id, "incomplete", listed(owners));
  return owners.length ? { id, state: "info", facts: listed(owners) } : { id, state: "info", facts: [fact("owner_not_listed")] };
}

/** Register účtovných závierok: `ruz_financial_profile`. */
export function skRevenue(reply: RegistryReply): CompanyRow {
  const id = "revenue";
  if (!reply.ok) return unverified(id, reply.reason);
  const value = reply.value;
  if (!isRecord(value) || typeof value.found !== "boolean") return unreadable(id);
  if (value.ambiguous === true) return unverified(id, "incomplete");
  const series = records(value.years).flatMap((year) => {
    const revenue = records(year.indicators).find((item) => item.key === "revenue" && item.available === true);
    return typeof year.year === "number" && typeof revenue?.value === "number" ? [{ year: year.year, value: revenue.value }] : [];
  }).sort((left, right) => left.year - right.year).slice(-4);
  return series.length ? { id, state: "info", facts: [], series } : { id, state: "info", facts: [fact("revenue_none")] };
}

/** ARES: `lookup_by_ico` (JSON alebo česká veta) a `get_statutaries` (text). */
export function czSubject(lookup: RegistryReply, statutaries: RegistryReply): CompanySubject {
  const failed = (id: CompanyRowId, reply: RegistryReply) => reply.ok ? unreadable(id) : unverified(id, reply.reason);
  const value = lookup.ok ? lookup.value : null;
  const record = isRecord(value) && text(value.obchodniJmeno) ? value : null;
  let company = failed("company", lookup);
  if (typeof value === "string" && /nenalezen/i.test(value)) company = { id: "company", state: "verify", facts: [fact("not_registered")] };
  const name = record && text(record.obchodniJmeno);
  if (record) {
    const ended = isoDay(record.datumZaniku);
    const liquidation = /v\s+likvidaci/i.test(name ?? "");
    company = ended ? { id: "company", state: "finding", facts: [fact("deleted", { date: ended })] }
      : { id: "company", state: liquidation ? "verify" : "info", facts: [fact("registered", { from: isoDay(record.datumVzniku) }), ...(liquidation ? [fact("liquidation")] : [])] };
  }
  const list = statutaries.ok && typeof statutaries.value === "string" ? statutaries.value : null;
  const people = [...(list ?? "").matchAll(/^\s*•\s*([^:]+):\s*(.+?)(?:\s*\((?:nar\.|IČO)[^)]*\))?\s*$/gm)].map((match) => ({ role: match[1]?.trim(), name: match[2]?.trim() }));
  let acting = failed("acting", statutaries);
  if (people.length) acting = { id: "acting", state: "info", facts: listed(people.map((person) => fact("acting_person", person))) };
  else if (list && /nemá (?:záznam ve Veřejném rejstříku|aktuální statutární orgán)/i.test(list)) acting = { id: "acting", state: "verify", facts: [fact("acting_nobody")] };
  return { company, acting, name, seat: record && isRecord(record.sidlo) ? text(record.sidlo.textovaAdresa) : null, people: people.flatMap((person) => person.name ?? []) };
}

/** ADIS: `check_dph_payer`. „Nenalezen“ znamená, že firma nie je plátce, nie že je spoľahlivá. */
export function czVat(reply: RegistryReply): CompanyRow {
  const id = "vat";
  if (!reply.ok) return unverified(id, reply.reason);
  const value = reply.value;
  if (typeof value === "string") return /NENALEZEN/.test(value) ? { id, state: "info", facts: [fact("vat_unregistered")] } : unreadable(id);
  if (!isRecord(value)) return unreadable(id);
  if (value.reliability === "ANO") return { id, state: "finding", facts: [fact("vat_unreliable", { date: isoDay(value.unreliable_since) })] };
  if (value.reliability === "NE") return { id, state: "clear", facts: [fact("vat_reliable")] };
  return value.reliability === "NENALEZEN" ? { id, state: "info", facts: [fact("vat_unregistered")] } : unreadable(id);
}

/** Insolvenčný rejstřík zatiaľ nemá doplnok, ktorý by appka vedela zavolať. */
export const czInsolvency = (): CompanyRow => unverified("insolvency", "no_source");

export type CompanyCounts = Record<CompanyRowState, number>;
export function companyCounts(rows: readonly CompanyRow[]): CompanyCounts {
  const counts: CompanyCounts = { finding: 0, verify: 0, clear: 0, unverified: 0, info: 0 };
  for (const row of rows) counts[row.state] += 1;
  return counts;
}

/** Verejná stránka registra k riadku. Priamy odkaz na záznam len tam, kde bol overený (30. 12. 2026). */
export function companyRowLink(id: CompanyRowId, country: CompanyCountry, ico: string): string | undefined {
  if (country === "cz") {
    if (id === "company" || id === "acting") return `https://ares.gov.cz/ekonomicke-subjekty?ico=${ico}`;
    return id === "vat" ? "https://adisspr.mfcr.cz/dpr/adis/idpr_pub/izdr/izdr.faces" : "https://isir.justice.cz";
  }
  const links: Partial<Record<CompanyRowId, string>> = {
    company: `https://www.orsr.sk/hladaj_ico.asp?ICO=${ico}&SID=0`,
    acting: `https://www.orsr.sk/hladaj_ico.asp?ICO=${ico}&SID=0`,
    taxes: "https://www.financnasprava.sk/sk/elektronicke-sluzby/verejne-sluzby/zoznamy",
    insolvency: "https://replik.justice.sk/ru-verejnost-web/",
    disqualification: "https://www.justice.gov.sk/sluzby/registre/",
    owner: "https://rpvs.gov.sk/rpvs/Partner/Partner/VyhladavaniePartnera?zachovatFiltre=false",
    revenue: "https://www.registeruz.sk/",
  };
  return links[id];
}
