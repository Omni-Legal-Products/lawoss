/** @jsxImportSource react */
/**
 * LAWOSS (návrh č. 98): karta úroku z omeškania. Zobrazí výsledok nástroja `lawoss_late_interest` a pri zmene vstupu
 * ho hneď prepočíta tou istou funkciou, akou ho počítal nástroj. Nič neposiela ani nezapisuje.
 */
import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Check, Copy, TriangleAlert } from "lucide-react";
import {
  BUNDLED_KEY_RATES,
  KeyRatesSchema,
  LateInterestClaimSchema,
  lateInterest,
  lateInterestOptions,
  lateInterestSources,
  lumpSumSource,
  type LateInterestClaim,
  type LateInterestFailure,
  type LateInterestMethod,
  type LateInterestResult,
  type LateInterestSource,
} from "@legalwork/types/lawoss-late-interest";
import { parseSourceCitation } from "@legalwork/types/lawoss-source-citation";
import { useMessageList } from "@/components/chat/message-list-provider";
import { currentLocale, t } from "@/i18n";
import { formatUiDate } from "@/lawoss/i18n/format-date";
import { useRequestPanelTab } from "@/react-app/domains/session/panel/panel-tab-destination";
import { legalSourceTab } from "./source-tab";
import "./chat-cards.css";
import "./late-interest-card.css";

export type LateInterestOutput = { claim: LateInterestClaim; total: number };
type Calculated = Extract<LateInterestResult, { ok: true }>;

/** Vstupy a suma z dokončeného volania; odmietnutý výpočet kartu nemá, vysvetlí ho agent. */
export function lateInterestOutputOf(output: unknown): LateInterestOutput | null {
  let value = output;
  if (typeof output === "string") {
    try { value = JSON.parse(output); } catch { return null; }
  }
  if (!value || typeof value !== "object" || Reflect.get(value, "ok") !== true) return null;
  const claim = LateInterestClaimSchema.safeParse(Reflect.get(value, "claim"));
  const total: unknown = Reflect.get(value, "total");
  return claim.success && typeof total === "number" ? { claim: claim.data, total } : null;
}

const NUMBER = /^\d+(?:\.\d+)?$/;
/** „12 480,50“, „12.480,50“ aj „12,480.50“. Oddeľovač pred presne tromi číslicami oddeľuje tisíce. */
export function parseAmount(text: string): number | null {
  const compact = text.replace(/[\s\u00a0\u202f€]|Kč|EUR|CZK/gi, "");
  const last = Math.max(compact.lastIndexOf(","), compact.lastIndexOf("."));
  const decimals = last < 0 ? "" : compact.slice(last + 1);
  const whole = last < 0 || decimals.length === 3 ? compact : compact.slice(0, last);
  const normal = whole.replace(/[.,]/g, "") + (whole === compact ? "" : `.${decimals}`);
  return NUMBER.test(normal) ? Number(normal) : null;
}
export function parseRate(text: string): number | null {
  const normal = text.replace(/[\s\u00a0\u202f%]/g, "").replace(",", ".");
  return NUMBER.test(normal) ? Number(normal) : null;
}

const day = (value: string): string => formatUiDate(`${value}T12:00:00`);
const plain = (value: number): string => new Intl.NumberFormat(currentLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const money = (value: number, currency: string): string =>
  new Intl.NumberFormat(currentLocale(), { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(value);
const percent = (value: number): string => `${new Intl.NumberFormat(currentLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(value)} %`;
const days = (value: number): string => new Intl.NumberFormat(currentLocale(), { style: "unit", unit: "day", unitDisplay: "long" }).format(value);
const period = (from: string, to: string): string => from === to ? day(from) : t("lawoss.late_interest.period", { from: day(from), to: day(to) });

function basisTitle(result: Calculated): string {
  const margin = String(result.margin ?? 0);
  if (result.rule === "sk_variable") return t("lawoss.late_interest.basis_variable", { margin });
  if (result.rule === "cz_statutory") return t("lawoss.late_interest.basis_cz", { margin });
  if (result.margin === null) return t("lawoss.late_interest.basis_agreed");
  return t("lawoss.late_interest.basis_fixed", { margin });
}

function basisValue(result: Calculated): string {
  const rates = [...new Set(result.segments.map((segment) => segment.base?.rate ?? segment.rate))];
  return rates.length > 3
    ? t("lawoss.late_interest.period", { from: percent(Math.min(...rates)), to: percent(Math.max(...rates)) })
    : rates.map(percent).join(" · ");
}

const REFUSAL: Record<LateInterestFailure, () => string> = {
  not_due: () => t("lawoss.late_interest.refusal_not_due"),
  before_coverage: () => t("lawoss.late_interest.refusal_before_coverage"),
  old_obligation: () => t("lawoss.late_interest.refusal_old_obligation"),
  after_coverage: () => t("lawoss.late_interest.refusal_after_coverage"),
  no_rate: () => t("lawoss.late_interest.refusal_no_rate"),
};
const refusalText = (claim: LateInterestClaim, reason: LateInterestFailure): string =>
  claim.jurisdiction === "cz" && reason === "before_coverage" ? t("lawoss.late_interest.refusal_before_coverage_cz") : REFUSAL[reason]();

const bankOf = (claim: LateInterestClaim): string => claim.jurisdiction === "sk" ? "ECB" : t("lawoss.late_interest.cnb");

function conventionText(claim: LateInterestClaim, result: Calculated): string {
  return [
    t("lawoss.late_interest.year"),
    result.confirmedUntil ? t("lawoss.late_interest.confirmed", { bank: bankOf(claim), date: day(result.confirmedUntil) }) : null,
    // Súčet zaokrúhlených úsekov sa môže líšiť o cent.
    Math.round(result.segments.reduce((sum, segment) => sum + segment.amount, 0) * 100) !== Math.round(result.total * 100) ? t("lawoss.late_interest.rounding") : null,
  ].filter(Boolean).join(" ");
}

function warningTexts(claim: LateInterestClaim, result: Calculated): string[] {
  return [
    ...(result.unconfirmed.length && result.confirmedUntil ? [t("lawoss.late_interest.provisional", { bank: bankOf(claim), date: day(result.confirmedUntil) })] : []),
    ...(result.warnings.includes("new_civil_code") ? [t("lawoss.late_interest.new_civil_code")] : []),
    ...(result.warnings.includes("above_consumer_cap") ? [t("lawoss.late_interest.consumer_cap")] : []),
  ];
}

/** Rozpis do správy a do schránky. */
export function lateInterestBreakdown(claim: LateInterestClaim, result: Calculated): string {
  const labels = lateInterestSources(claim, result.rule).map((source) => source.label).join(", ");
  return [
    `${t("lawoss.late_interest.title", { date: day(result.until) })}: ${money(result.total, claim.currency)}`,
    `${t("lawoss.late_interest.principal")}: ${money(claim.principal, claim.currency)}, ${t("lawoss.late_interest.due").toLowerCase()}: ${day(claim.due)}`,
    ...result.segments.map((segment) => `- ${period(segment.from, segment.to)} (${days(segment.days)}): ${percent(segment.rate)}, ${money(segment.amount, claim.currency)}`),
    `${basisTitle(result)} (${labels})`,
    ...(result.perDay.amount === null ? [] : [`${t("lawoss.late_interest.per_day")}: ${money(result.perDay.amount, claim.currency)}${result.perDay.to ? ` (${t("lawoss.late_interest.until_day", { date: day(result.perDay.to) })})` : ""}`]),
    ...(result.lumpSum ? [`${t("lawoss.late_interest.lump_sum")}: ${money(result.lumpSum.amount, result.lumpSum.currency)} (${t("lawoss.late_interest.lump_sum_note")}, ${lumpSumSource(claim).label})`] : []),
    conventionText(claim, result),
    ...warningTexts(claim, result),
  ].join("\n");
}

function SourceLinks({ sources }: { sources: LateInterestSource[] }) {
  const openTab = useRequestPanelTab();
  return <>{sources.map((source, index) => {
    const [jurisdiction, number, year] = source.act.split("/");
    const target = parseSourceCitation(`lawoss-zdroj://${jurisdiction}/predpis/${number}/${year}/${source.provision}`);
    return <span key={source.label}>{index > 0 && ", "}
      {target ? <button type="button" className="lw-li-source" onClick={() => openTab(legalSourceTab(target, source.label, source.quote), { preview: true, besideChat: true })}>{source.label}</button> : source.label}
    </span>;
  })}</>;
}

function Choice<Value extends string>({ label, value, options, onChange }: { label: string; value: Value; options: Array<{ value: Value; label: string }>; onChange: (value: Value) => void }) {
  const id = useId();
  return <fieldset className="lw-li-choice"><legend>{label}</legend>
    <div>{options.map((option) => <label key={option.value} data-on={option.value === value || undefined}>
      <input type="radio" name={id} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)} />{option.label}
    </label>)}</div>
  </fieldset>;
}

const optionTitle = (claim: LateInterestClaim): string =>
  claim.relation === "civil" ? t("lawoss.late_interest.option_civil") : claim.method === "variable" ? t("lawoss.late_interest.option_variable") : t("lawoss.late_interest.option_fixed");

const MAX_BLOCKS = 4;

export function LateInterestCard({ output }: { output: LateInterestOutput }) {
  const { setPrompt, readOnly, legalworkClient } = useMessageList();
  const id = useId();
  const { claim: initial } = output;
  const [claim, setClaim] = useState(initial);
  const [principal, setPrincipal] = useState(() => plain(initial.principal));
  const [agreedRate, setAgreedRate] = useState(() => initial.agreedRate === undefined ? "" : new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 4, useGrouping: false }).format(initial.agreedRate));
  const [done, setDone] = useState<"inserted" | "copied" | null>(null);
  const { data: rates = BUNDLED_KEY_RATES } = useQuery({
    queryKey: ["lawoss", "key-rates", legalworkClient?.baseUrl],
    queryFn: async ({ signal }) => KeyRatesSchema.parse(await legalworkClient?.lawossCommentaryRequest("GET", "/key-rates", { signal, timeoutMs: 20_000 })),
    enabled: Boolean(legalworkClient),
    staleTime: 60 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const change = (next: Partial<LateInterestClaim>) => { setDone(null); setClaim((current) => ({ ...current, ...next })); };
  const setRelation = (relation: LateInterestClaim["relation"]) =>
    change({ relation, method: claim.method === "agreed" ? "agreed" : claim.jurisdiction === "sk" && relation === "commercial" ? "variable" : "fixed" });

  const valid = parseAmount(principal) !== null && (claim.method !== "agreed" || parseRate(agreedRate) !== null) && LateInterestClaimSchema.safeParse(claim).success;
  const result = valid ? lateInterest(claim, rates) : null;
  const calculated = result?.ok ? result : null;
  const sk = claim.jurisdiction === "sk";
  const choice = sk && claim.relation === "commercial";
  const methods: Array<{ value: LateInterestMethod; label: string }> = [
    ...(choice ? [{ value: "variable" as const, label: t("lawoss.late_interest.method_variable") }] : []),
    { value: "fixed", label: choice ? t("lawoss.late_interest.method_fixed") : t("lawoss.late_interest.method_statutory") },
    { value: "agreed", label: t("lawoss.late_interest.method_agreed") },
  ];
  const options = calculated ? lateInterestOptions(claim).flatMap((option) => {
    const value = lateInterest(option, rates);
    return value.ok ? [{ option, value }] : [];
  }) : [];
  const variableTotal = options.find(({ option }) => option.method === "variable")?.value.total ?? 0;
  const updatedSince = claim === initial && calculated && calculated.total !== output.total;

  const optionNote = (option: LateInterestClaim, value: Calculated): string => {
    if (option.method === "variable") return t("lawoss.late_interest.option_variable_note");
    if (option.relation === "civil") return t("lawoss.late_interest.option_civil_note", { rate: percent(value.segments[0]?.rate ?? 0) });
    const difference = Math.round((value.total - variableTotal) * 100) / 100;
    return difference === 0 ? t("lawoss.late_interest.option_fixed_same")
      : difference > 0 ? t("lawoss.late_interest.option_fixed_more", { amount: money(difference, claim.currency) })
        : t("lawoss.late_interest.option_fixed_less", { amount: money(-difference, claim.currency) });
  };
  const copy = () => {
    if (!calculated) return;
    void navigator.clipboard?.writeText(lateInterestBreakdown(claim, calculated)).then(() => setDone("copied"), () => undefined);
  };

  return <section className="lw-ccard lw-li" data-active aria-label={t("lawoss.late_interest.card")}>
    <div className="lw-li-grid">
      <div className="lw-li-inputs">
        <div className="lw-li-field"><label htmlFor={`${id}-principal`}>{t("lawoss.late_interest.principal")} ({claim.currency === "EUR" ? "€" : "Kč"})</label>
          <input id={`${id}-principal`} className="lw-ccard-input" inputMode="decimal" value={principal} aria-invalid={parseAmount(principal) === null || undefined}
            onChange={(event) => { setPrincipal(event.target.value); const amount = parseAmount(event.target.value); if (amount !== null) change({ principal: amount }); }}
            onBlur={() => { const amount = parseAmount(principal); if (amount !== null) setPrincipal(plain(amount)); }} /></div>
        <div className="lw-li-field"><label htmlFor={`${id}-due`}>{t("lawoss.late_interest.due")}</label>
          <input id={`${id}-due`} className="lw-ccard-input" type="date" value={claim.due} onChange={(event) => change({ due: event.target.value })} /></div>
        <div className="lw-li-field"><label htmlFor={`${id}-until`}>{t("lawoss.late_interest.until")}</label>
          <input id={`${id}-until`} className="lw-ccard-input" type="date" value={claim.until} onChange={(event) => change({ until: event.target.value })} /></div>
        <Choice label={t("lawoss.late_interest.relation")} value={claim.relation} onChange={setRelation} options={[
          { value: "commercial", label: sk ? t("lawoss.late_interest.relation_commercial") : t("lawoss.late_interest.relation_business") },
          { value: "civil", label: sk ? t("lawoss.late_interest.relation_civil") : t("lawoss.late_interest.relation_other") },
        ]} />
        <Choice label={t("lawoss.late_interest.method")} value={claim.method} options={methods}
          onChange={(method) => change({ method, ...(method === "agreed" ? { agreedRate: parseRate(agreedRate) ?? undefined } : {}) })} />
        {claim.method === "agreed" && <div className="lw-li-field"><label htmlFor={`${id}-rate`}>{t("lawoss.late_interest.agreed_rate")}</label>
          <input id={`${id}-rate`} className="lw-ccard-input" inputMode="decimal" value={agreedRate} aria-invalid={parseRate(agreedRate) === null || undefined}
            onChange={(event) => { setAgreedRate(event.target.value); change({ agreedRate: parseRate(event.target.value) ?? undefined }); }} /></div>}
        <small className="lw-li-hint">{t("lawoss.late_interest.hint")}</small>
      </div>
      <div className="lw-li-result" aria-live="polite">
        {!result && <p className="lw-li-refusal">{t("lawoss.late_interest.incomplete")}</p>}
        {result && !result.ok && <p className="lw-li-refusal"><TriangleAlert aria-hidden size={15} />{refusalText(claim, result.reason)}</p>}
        {calculated && <>
          <small>{t("lawoss.late_interest.title", { date: day(calculated.until) })}</small>
          <strong className="lw-li-total">{money(calculated.total, claim.currency)}</strong>
          {warningTexts(claim, calculated).map((text) => <p key={text} className="lw-li-warning"><TriangleAlert aria-hidden size={14} />{text}</p>)}
          {updatedSince && <p className="lw-li-warning"><TriangleAlert aria-hidden size={14} />{t("lawoss.late_interest.updated", { amount: money(output.total, initial.currency) })}</p>}
          <ol className="lw-li-segments" data-list={calculated.segments.length > MAX_BLOCKS || undefined}>
            {calculated.segments.map((segment) => <li key={segment.from} style={{ flexGrow: segment.days }}>
              <small>{period(segment.from, segment.to)} <span>· {days(segment.days)}</span></small><b>{percent(segment.rate)}</b><small>{money(segment.amount, claim.currency)}</small>
            </li>)}
          </ol>
          <dl className="lw-li-rows">
            <div><dt>{basisTitle(calculated)}</dt><dd>{basisValue(calculated)}</dd><dd className="lw-li-note"><SourceLinks sources={lateInterestSources(claim, calculated.rule)} /></dd></div>
            <div><dt>{t("lawoss.late_interest.per_day")}</dt><dd>{calculated.perDay.amount === null ? "–" : money(calculated.perDay.amount, claim.currency)}</dd>
              {calculated.perDay.to && <dd className="lw-li-note">{calculated.perDay.amount === null ? t("lawoss.late_interest.per_day_unknown") : t("lawoss.late_interest.per_day_until", { date: day(calculated.perDay.to) })}</dd>}</div>
            {calculated.lumpSum && <div><dt>{t("lawoss.late_interest.lump_sum")}</dt><dd>{money(calculated.lumpSum.amount, calculated.lumpSum.currency)}</dd>
              <dd className="lw-li-note">{t("lawoss.late_interest.lump_sum_note")} · <SourceLinks sources={[lumpSumSource(claim)]} /></dd></div>}
          </dl>
          <div className="lw-li-actions">
            {!readOnly && <button type="button" className="lw-ccard-submit" onClick={() => { setPrompt(lateInterestBreakdown(claim, calculated)); setDone("inserted"); }}>
              {done === "inserted" ? <Check aria-hidden size={14} /> : <ArrowUpRight aria-hidden size={14} />}{done === "inserted" ? t("lawoss.chat_cards.inserted") : t("lawoss.chat_cards.form_submit")}</button>}
            <button type="button" className="lw-li-copy" onClick={copy}>{done === "copied" ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}{done === "copied" ? t("lawoss.late_interest.copied") : t("lawoss.late_interest.copy")}</button>
          </div>
          <small>{conventionText(claim, calculated)}</small>
        </>}
      </div>
    </div>
    {options.length > 0 && <div className="lw-li-options" role="group" aria-label={t("lawoss.late_interest.compare")}>{options.map(({ option, value }) => {
      const active = claim.method === option.method && claim.relation === option.relation;
      return <button key={`${option.relation}-${option.method}`} type="button" aria-pressed={active} onClick={() => change({ relation: option.relation, method: option.method })}>
        <span>{optionTitle(option)}</span><b>{money(value.total, claim.currency)}</b><small>{optionNote(option, value)}</small>
      </button>;
    })}</div>}
  </section>;
}
