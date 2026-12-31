/** @jsxImportSource react */
/**
 * LAWOSS (návrh č. 99): karta overenia firmy. Stavy, počty aj vetu hore skladá appka z riadkov, ktoré vznikli z odpovedí
 * registrov; text modelu sa na kartu nedostane. Karta nič neposiela ani nezapisuje, tlačidlá iba vložia správu.
 */
import { useState } from "react";
import { ArrowUpRight, Check, FolderDown, RotateCw } from "lucide-react";
import {
  COMPANY_ROW_STATES,
  CompanyCheckSchema,
  CompanyChoiceSchema,
  companyCounts,
  type CompanyCheck,
  type CompanyChoice,
  type CompanyCountry,
  type CompanyFact,
  type CompanyFactCode,
  type CompanyRow,
  type CompanyRowId,
  type CompanyRowState,
  type UnverifiedReason,
} from "@legalwork/types/lawoss-company-check";
import { useMessageList } from "@/components/chat/message-list-provider";
import { currentLocale, t } from "@/i18n";
import { formatUiDate } from "@/lawoss/i18n/format-date";
import "./chat-cards.css";
import "./company-check-card.css";

export type CompanyCard = { kind: "company-check"; check: CompanyCheck } | { kind: "company-choice"; choice: CompanyChoice };

/** Karta z dokončeného volania; odmietnutú otázku vysvetlí agent. */
export function companyCardOf(output: unknown): CompanyCard | null {
  let value = output;
  if (typeof output === "string") {
    try { value = JSON.parse(output); } catch { return null; }
  }
  if (!value || typeof value !== "object" || Reflect.get(value, "ok") !== true) return null;
  const check = CompanyCheckSchema.safeParse(value);
  if (check.success) return { kind: "company-check", check: check.data };
  const choice = CompanyChoiceSchema.safeParse(value);
  return choice.success ? { kind: "company-choice", choice: choice.data } : null;
}

const STATE: Record<CompanyRowState, () => string> = {
  finding: () => t("lawoss.company_check.state_finding"),
  verify: () => t("lawoss.company_check.state_verify"),
  clear: () => t("lawoss.company_check.state_clear"),
  unverified: () => t("lawoss.company_check.state_unverified"),
  info: () => t("lawoss.company_check.state_info"),
};
const ROW: Record<CompanyRowId, () => string> = {
  company: () => t("lawoss.company_check.row_company"),
  acting: () => t("lawoss.company_check.row_acting"),
  taxes: () => t("lawoss.company_check.row_taxes"),
  vat: () => t("lawoss.company_check.row_vat"),
  insolvency: () => t("lawoss.company_check.row_insolvency"),
  disqualification: () => t("lawoss.company_check.row_disqualification"),
  owner: () => t("lawoss.company_check.row_owner"),
  revenue: () => t("lawoss.company_check.row_revenue"),
};
const REASON: Record<UnverifiedReason, () => string> = {
  not_installed: () => t("lawoss.company_check.reason_not_installed"),
  turned_off: () => t("lawoss.company_check.reason_turned_off"),
  needs_sign_in: () => t("lawoss.company_check.reason_needs_sign_in"),
  not_permitted: () => t("lawoss.company_check.reason_not_permitted"),
  no_key: () => t("lawoss.company_check.reason_no_key"),
  limit: () => t("lawoss.company_check.reason_limit"),
  timeout: () => t("lawoss.company_check.reason_timeout"),
  no_answer: () => t("lawoss.company_check.reason_no_answer"),
  incomplete: () => t("lawoss.company_check.reason_incomplete"),
  stale: () => t("lawoss.company_check.reason_stale"),
  no_name: () => t("lawoss.company_check.reason_no_name"),
  no_source: () => t("lawoss.company_check.reason_no_source"),
};
/** Opakovanie pomôže len pri prechodnej prekážke. */
const RETRY: ReadonlySet<UnverifiedReason> = new Set(["limit", "timeout", "no_answer", "incomplete", "stale", "no_name"]);

function sourceName(id: CompanyRowId, country: CompanyCountry): string {
  if (country === "cz") {
    if (id === "vat") return t("lawoss.company_check.source_adis");
    return id === "insolvency" ? t("lawoss.company_check.source_isir") : t("lawoss.company_check.source_ares");
  }
  if (id === "taxes") return t("lawoss.company_check.source_fs");
  if (id === "insolvency") return t("lawoss.company_check.source_ru");
  if (id === "disqualification") return t("lawoss.company_check.source_disq");
  if (id === "owner") return t("lawoss.company_check.source_rpvs");
  return id === "revenue" ? t("lawoss.company_check.source_ruz") : t("lawoss.company_check.source_orsr");
}

/** Dátum sa v úzkom stĺpci nesmie zalomiť. */
const day = (value: string): string => formatUiDate(`${value}T12:00:00`).replaceAll(" ", "\u00a0");
const euros = (value: number): string => new Intl.NumberFormat(currentLocale(), { style: "currency", currency: "EUR", currencyDisplay: "narrowSymbol", minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }).format(value);
const thousands = (value: number): string => new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 0 }).format(value / 1000);

type Values = NonNullable<CompanyFact["values"]>;
const str = (values: Values, key: string): string => values[key] === undefined ? "" : String(values[key]);
const amount = (values: Values): string => typeof values.amount === "number" ? euros(values.amount) : "";
const since = (value: string): string => value ? t("lawoss.company_check.since", { date: day(value) }) : "";
const on = (value: string): string => value ? t("lawoss.company_check.on", { date: day(value) }) : "";
const parts = (...items: string[]): string => items.filter(Boolean).join(", ");
/** Údaj s dátumom bez čiarky: „Zapísaná od 14. 5. 2019“. */
const dated = (...items: string[]): string => items.filter(Boolean).join(" ");
const proceeding = (label: string, v: Values): string => `${label}: ${parts(str(v, "kind"), str(v, "mark"), str(v, "status"), on(str(v, "date")))}`;

const FACT: Record<CompanyFactCode, (values: Values) => string> = {
  registered: (v) => dated(t("lawoss.company_check.fact_registered"), since(str(v, "from"))),
  deleted: (v) => dated(t("lawoss.company_check.fact_deleted"), on(str(v, "date"))),
  liquidation: (v) => dated(t("lawoss.company_check.fact_liquidation"), since(str(v, "date"))),
  insolvency_noted: (v) => dated(v.kind === "konkurz" ? t("lawoss.company_check.fact_konkurz") : t("lawoss.company_check.fact_restructuring"), since(str(v, "date"))),
  insolvency_noted_ended: (v) => dated(v.kind === "konkurz" ? t("lawoss.company_check.fact_konkurz_ended") : t("lawoss.company_check.fact_restructuring_ended"), on(str(v, "date"))),
  not_registered: () => t("lawoss.company_check.fact_not_registered"),
  several_records: () => t("lawoss.company_check.fact_several_records"),
  equity: (v) => t("lawoss.company_check.fact_equity", { amount: amount(v) }),
  acting_person: (v) => parts(dated(str(v, "role"), str(v, "name")), v.from ? t("lawoss.company_check.in_office", { date: day(str(v, "from")) }) : ""),
  acting_recent: (v) => FACT.acting_person(v),
  acting_rule: (v) => str(v, "text"),
  acting_nobody: () => t("lawoss.company_check.fact_acting_nobody"),
  tax_debtor: (v) => parts(t("lawoss.company_check.fact_tax_debtor"), amount(v), str(v, "name"), str(v, "address"), v.date ? t("lawoss.company_check.list_of", { date: day(str(v, "date")) }) : ""),
  tax_not_debtor: (v) => parts(t("lawoss.company_check.fact_tax_not_debtor"), v.date ? t("lawoss.company_check.list_of", { date: day(str(v, "date")) }) : ""),
  vat_payer: () => t("lawoss.company_check.fact_vat_payer"),
  vat_not_payer: () => t("lawoss.company_check.fact_vat_not_payer"),
  vat_grounds: (v) => dated(t("lawoss.company_check.fact_vat_grounds"), on(str(v, "date"))),
  vat_removed: (v) => dated(t("lawoss.company_check.fact_vat_removed"), on(str(v, "date"))),
  vat_unreliable: (v) => dated(t("lawoss.company_check.fact_vat_unreliable"), since(str(v, "date"))),
  vat_reliable: () => t("lawoss.company_check.fact_vat_reliable"),
  vat_unregistered: () => t("lawoss.company_check.fact_vat_unregistered"),
  proceeding_open: (v) => proceeding(t("lawoss.company_check.fact_proceeding_open"), v),
  proceeding_closed: (v) => proceeding(t("lawoss.company_check.fact_proceeding_closed"), v),
  proceeding_none: () => t("lawoss.company_check.fact_proceeding_none"),
  ban_match: (v) => parts(t("lawoss.company_check.fact_ban_match", { name: str(v, "name") }), v.from && v.to ? t("lawoss.company_check.fact_ban_period", { from: day(str(v, "from")), to: day(str(v, "to")) }) : ""),
  ban_similar: (v) => t("lawoss.company_check.fact_ban_similar", { name: str(v, "found") || str(v, "name") }),
  ban_none: (v) => t("lawoss.company_check.fact_ban_none", { names: str(v, "names") }),
  ban_unchecked: (v) => t("lawoss.company_check.fact_ban_unchecked", { names: str(v, "names") }),
  owner_person: (v) => dated(str(v, "name"), since(str(v, "from"))),
  owner_not_listed: () => t("lawoss.company_check.fact_owner_not_listed"),
  revenue_none: () => t("lawoss.company_check.fact_revenue_none"),
  more: (v) => t("lawoss.company_check.fact_more", { count: typeof v.count === "number" ? v.count : 0 }),
};
const factText = (fact: CompanyFact): string => FACT[fact.code](fact.values ?? {});

/** Vety do nadpisu od najvážnejšej. */
const HEAD: ReadonlyArray<readonly [CompanyFactCode, () => string]> = [
  ["deleted", () => t("lawoss.company_check.head_deleted")],
  ["not_registered", () => t("lawoss.company_check.head_not_registered")],
  ["insolvency_noted", () => t("lawoss.company_check.head_insolvency")],
  ["proceeding_open", () => t("lawoss.company_check.head_insolvency")],
  ["tax_debtor", () => t("lawoss.company_check.head_tax_debtor")],
  ["vat_unreliable", () => t("lawoss.company_check.head_vat_unreliable")],
  ["liquidation", () => t("lawoss.company_check.head_liquidation")],
  ["ban_match", () => t("lawoss.company_check.head_ban")],
  ["ban_similar", () => t("lawoss.company_check.head_ban")],
  ["proceeding_closed", () => t("lawoss.company_check.head_insolvency_ended")],
  ["insolvency_noted_ended", () => t("lawoss.company_check.head_insolvency_ended")],
  ["acting_nobody", () => t("lawoss.company_check.head_acting_nobody")],
  ["several_records", () => t("lawoss.company_check.head_several_records")],
  ["acting_recent", () => t("lawoss.company_check.head_acting_recent")],
  ["vat_removed", () => t("lawoss.company_check.head_vat")],
  ["vat_grounds", () => t("lawoss.company_check.head_vat")],
];

/** Najviac dve vety o nálezoch a veciach na overenie. Bez nich povie, čo sa overiť nepodarilo. */
export function companyHeadline(rows: readonly CompanyRow[]): string {
  const codes = new Set(rows.filter((row) => row.state === "finding" || row.state === "verify").flatMap((row) => row.facts.map((fact) => fact.code)));
  const found = [...new Set(HEAD.flatMap(([code, sentence]) => codes.has(code) ? [sentence()] : []))].slice(0, 2);
  if (found.length) return found.join(" ");
  const counts = companyCounts(rows);
  if (counts.unverified === rows.length) return t("lawoss.company_check.head_nothing");
  return [t("lawoss.company_check.head_none"), counts.unverified ? t("lawoss.company_check.head_unverified") : ""].filter(Boolean).join(" ");
}

const label = (check: CompanyCheck): string => [check.name, t("lawoss.company_check.ico", { ico: check.ico })].filter(Boolean).join(", ");
const checkedAt = (check: CompanyCheck): string =>
  t("lawoss.company_check.checked", { date: new Date(check.checkedAt).toLocaleString(currentLocale(), { dateStyle: "medium", timeStyle: "short" }) });

function rowTexts(row: CompanyRow): string[] {
  return [
    ...(row.reason ? [REASON[row.reason]()] : []),
    ...row.facts.map(factText),
    ...(row.series ? [row.series.map((item) => `${item.year}: ${thousands(item.value)}`).join(", ")] : []),
  ];
}

/** Záznam do správy a do prípadu: každý riadok so stavom a registrom, aj to, čo sa neoverilo. */
export function companyRecord(check: CompanyCheck): string {
  return [
    `${t("lawoss.company_check.card")}: ${label(check)}`,
    [check.seat, checkedAt(check)].filter(Boolean).join(", "),
    ...check.rows.map((row) => `- ${ROW[row.id]()}: ${STATE[row.state]()}. ${rowTexts(row).join("; ")} (${sourceName(row.id, check.country)}${row.link ? `, ${row.link}` : ""})`),
    t("lawoss.company_check.not_covered"),
  ].join("\n");
}

function Revenue({ series }: { series: NonNullable<CompanyRow["series"]> }) {
  const top = Math.max(...series.map((item) => item.value), 1);
  return <span className="lw-cc-bars">{series.map((item) => <span key={item.year}>
    <b>{thousands(item.value)}</b><i aria-hidden style={{ height: `${Math.max(2, Math.round((Math.max(item.value, 0) / top) * 22))}px` }} /><small>{item.year}</small>
  </span>)}</span>;
}

export function CompanyCheckCard({ check }: { check: CompanyCheck }) {
  const { setPrompt, readOnly } = useMessageList();
  const [done, setDone] = useState<string | null>(null);
  const insert = (key: string, text: string) => { setPrompt(text); setDone(key); };
  const counts = companyCounts(check.rows);
  return <section className="lw-ccard lw-cc" data-active aria-label={t("lawoss.company_check.card")}>
    <header className="lw-cc-head">
      <p>{[check.name, t("lawoss.company_check.ico", { ico: check.ico }), checkedAt(check)].filter(Boolean).join(" · ")}</p>
      <h3>{companyHeadline(check.rows)}</h3>
      <div className="lw-cc-counts">{COMPANY_ROW_STATES.filter((state) => counts[state] > 0 && state !== "info").map((state) =>
        <span key={state} className="lw-cc-pill" data-state={state}>{STATE[state]()} <b>{counts[state]}</b></span>)}</div>
    </header>
    <ul className="lw-cc-rows">{check.rows.map((row) => <li key={row.id}>
      <b>{ROW[row.id]()}</b>
      <div className="lw-cc-facts">
        {row.reason && <span>{REASON[row.reason]()}{!readOnly && RETRY.has(row.reason) && <button type="button" onClick={() => insert(row.id, t("lawoss.company_check.retry_prompt", { row: ROW[row.id](), company: label(check) }))}>
          {done === row.id ? <Check aria-hidden size={12} /> : <RotateCw aria-hidden size={12} />}{done === row.id ? t("lawoss.chat_cards.inserted") : t("lawoss.company_check.retry")}</button>}</span>}
        {row.facts.map((fact, index) => <span key={index} data-rule={fact.code === "acting_rule" || undefined}>{factText(fact)}</span>)}
        {row.series && <Revenue series={row.series} />}
      </div>
      {row.link ? <a href={row.link} target="_blank" rel="noopener noreferrer">{sourceName(row.id, check.country)}</a> : <small>{sourceName(row.id, check.country)}</small>}
      <span className="lw-cc-pill" data-state={row.state}>{STATE[row.state]()}</span>
    </li>)}</ul>
    <footer className="lw-cc-foot">
      {!readOnly && <>
        <button type="button" className="lw-ccard-submit" onClick={() => insert("save", `${t("lawoss.company_check.save_prompt")}\n\n${companyRecord(check)}`)}>
          {done === "save" ? <Check aria-hidden size={14} /> : <FolderDown aria-hidden size={14} />}{done === "save" ? t("lawoss.chat_cards.inserted") : t("lawoss.company_check.save")}</button>
        <button type="button" className="lw-cc-second" onClick={() => insert("insert", companyRecord(check))}>
          {done === "insert" ? <Check aria-hidden size={14} /> : <ArrowUpRight aria-hidden size={14} />}{done === "insert" ? t("lawoss.chat_cards.inserted") : t("lawoss.chat_cards.form_submit")}</button>
      </>}
      <small>{t("lawoss.company_check.not_covered")}</small>
    </footer>
  </section>;
}

/** Výber iba vloží správu, preto ostáva použiteľný aj vtedy, keď pod ním agent napísal vetu. */
export function CompanyChoiceCard({ choice }: { choice: CompanyChoice }) {
  const { setPrompt, readOnly } = useMessageList();
  const [picked, setPicked] = useState<number | null>(null);
  return <section className="lw-ccard lw-cc-choice" data-active={!readOnly || undefined} aria-label={t("lawoss.company_check.choice_title")}>
    <h3>{t("lawoss.company_check.choice_title")}</h3>
    <p>{t("lawoss.company_check.choice_hint", { query: choice.query })}</p>
    <div>{choice.choices.map((item, index) => <button key={`${item.ico}-${index}`} type="button" disabled={readOnly} data-picked={picked === index || undefined}
      onClick={() => { setPrompt(t("lawoss.company_check.choice_prompt", { name: item.name, ico: item.ico })); setPicked(index); }}>
      <b>{item.name}</b><small>{[t("lawoss.company_check.ico", { ico: item.ico }), item.note].filter(Boolean).join(" · ")}</small>
      {picked === index && <Check aria-hidden size={14} />}
    </button>)}</div>
    {choice.more && <p>{t("lawoss.company_check.choice_more")}</p>}
  </section>;
}
