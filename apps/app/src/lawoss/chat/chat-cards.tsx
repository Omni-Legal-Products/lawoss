/** @jsxImportSource react */
/**
 * LAWOSS nápad 88 (spec 2026-12-18): tlačidlá ďalších krokov a formulár namiesto otázok v texte.
 * Karta len vloží text do poľa správy (`setPrompt`); poslanie ostáva na advokátovi. Aktívna je len
 * v poslednej odpovedi, staršie karty sú len na čítanie. Skupinu skladá `components/chat/utils.ts`,
 * vykresľuje `components/chat/message-list.tsx` (PATCHES.md).
 */
import { useId, useState, type FormEvent } from "react";
import { getToolName, type DynamicToolUIPart, type ToolUIPart } from "ai";
import { ArrowUpRight, Check, ClipboardList, Sparkles } from "lucide-react";
import {
  ASK_DETAILS_TOOL,
  AskDetailsInputSchema,
  NEXT_STEPS_TOOL,
  NextStepsInputSchema,
  detailsMessage,
  type AskDetailsInput,
  type DetailField,
  type NextStepsInput,
} from "@legalwork/types/lawoss-chat-cards";
import { LATE_INTEREST_TOOL } from "@legalwork/types/lawoss-late-interest";
import { COMPANY_CHECK_TOOL } from "@legalwork/types/lawoss-company-check";
import { CONTRACT_REVIEW_TOOL } from "@legalwork/types/lawoss-contract-review";
import { useMessageList } from "@/components/chat/message-list-provider";
import { t } from "@/i18n";
import { CompanyCheckCard, CompanyChoiceCard, companyCardOf, type CompanyCard } from "./company-check-card";
import { ContractReviewCard, contractReviewCardOf, type ContractReviewCardData } from "./contract-review-card";
import { LateInterestCard, lateInterestOutputOf, type LateInterestOutput } from "./late-interest-card";
import "./chat-cards.css";

type Part = ToolUIPart | DynamicToolUIPart;
export type ChatCard = { kind: "next-steps"; input: NextStepsInput } | { kind: "ask-details"; input: AskDetailsInput } | { kind: "late-interest"; output: LateInterestOutput } | CompanyCard | ContractReviewCardData;

/** Platná karta z dokončeného volania, alebo `null` (volanie ostane bežným riadkom nástroja). */
export function chatCardOf(part: Part): ChatCard | null {
  if (part.state !== "output-available") return null;
  const name = getToolName(part);
  if (name === NEXT_STEPS_TOOL) {
    const parsed = NextStepsInputSchema.safeParse(part.input);
    return parsed.success ? { kind: "next-steps", input: parsed.data } : null;
  }
  if (name === ASK_DETAILS_TOOL) {
    const parsed = AskDetailsInputSchema.safeParse(part.input);
    return parsed.success ? { kind: "ask-details", input: parsed.data } : null;
  }
  if (name === LATE_INTEREST_TOOL) {
    const output = lateInterestOutputOf(part.output);
    return output && { kind: "late-interest", output };
  }
  if (name === COMPANY_CHECK_TOOL) return companyCardOf(part.output);
  if (name === CONTRACT_REVIEW_TOOL) return contractReviewCardOf(part.output);
  return null;
}

export function ChatCardView({ card, active }: { card: ChatCard; active: boolean }) {
  if (card.kind === "late-interest") return <LateInterestCard output={card.output} />;
  if (card.kind === "company-check") return <CompanyCheckCard check={card.check} />;
  if (card.kind === "contract-review") return <ContractReviewCard review={card.review} />;
  if (card.kind === "company-choice") return <CompanyChoiceCard choice={card.choice} />;
  return card.kind === "next-steps" ? <NextStepsCard input={card.input} active={active} /> : <AskDetailsCard input={card.input} active={active} />;
}

function NextStepsCard({ input, active }: { input: NextStepsInput; active: boolean }) {
  const { setPrompt, readOnly } = useMessageList();
  const [picked, setPicked] = useState<number | null>(null);
  const enabled = active && !readOnly;
  return <section className="lw-ccard lw-ccard-steps" data-active={enabled || undefined} aria-label={t("lawoss.chat_cards.next_title")}>
    <header className="lw-ccard-head"><Sparkles aria-hidden size={14} /><span>{t("lawoss.chat_cards.next_title")}</span>
      <small>{enabled ? t("lawoss.chat_cards.next_hint") : t("lawoss.chat_cards.past")}</small></header>
    <div className="lw-ccard-steps-list">{input.steps.map((step, index) =>
      <button key={index} type="button" className="lw-ccard-step" disabled={!enabled} title={step.prompt}
        data-picked={picked === index || undefined}
        onClick={() => { setPrompt(step.prompt); setPicked(index); }}>
        <span>{step.label}</span>{picked === index ? <Check aria-hidden size={14} /> : <ArrowUpRight aria-hidden size={14} />}
        {picked === index && <span className="sr-only">{t("lawoss.chat_cards.inserted")}</span>}
      </button>)}
    </div>
  </section>;
}

function FieldInput({ field, id, value, disabled, onChange }: { field: DetailField; id: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  if (field.type === "choice") {
    return <select id={id} className="lw-ccard-input" value={value} disabled={disabled} required={field.required} onChange={event => onChange(event.target.value)}>
      <option value="">{field.hint || t("lawoss.chat_cards.form_choose")}</option>
      {field.options?.map(option => <option key={option} value={option}>{option}</option>)}
    </select>;
  }
  return <input id={id} className="lw-ccard-input" type={field.type === "date" ? "date" : "text"} inputMode={field.type === "number" ? "decimal" : undefined}
    value={value} disabled={disabled} required={field.required} placeholder={field.hint} onChange={event => onChange(event.target.value)} />;
}

function AskDetailsCard({ input, active }: { input: AskDetailsInput; active: boolean }) {
  const { setPrompt, readOnly } = useMessageList();
  const id = useId();
  const [values, setValues] = useState<string[]>(() => input.fields.map(() => ""));
  const [sent, setSent] = useState(false);
  const enabled = active && !readOnly;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!enabled) return;
    setPrompt(detailsMessage(input, values, t("lawoss.chat_cards.form_unanswered")));
    setSent(true);
  };
  return <form className="lw-ccard lw-ccard-form" data-active={enabled || undefined} onSubmit={submit} aria-labelledby={`${id}-title`}>
    <header className="lw-ccard-head"><ClipboardList aria-hidden size={14} /><span>{t("lawoss.chat_cards.form_badge")}</span>
      {!enabled && <small>{t("lawoss.chat_cards.past")}</small>}</header>
    <h3 id={`${id}-title`} className="lw-ccard-title">{input.title}</h3>
    {input.description && <p className="lw-ccard-desc">{input.description}</p>}
    <div className="lw-ccard-fields">{input.fields.map((field, index) => {
      const fieldId = `${id}-f${index}`;
      return <div key={index} className="lw-ccard-field">
        <label htmlFor={fieldId}>{field.label}{field.required && <em> · {t("lawoss.chat_cards.form_required")}</em>}</label>
        <FieldInput field={field} id={fieldId} value={values[index] ?? ""} disabled={!enabled}
          onChange={value => { setSent(false); setValues(current => current.map((item, i) => i === index ? value : item)); }} />
      </div>;
    })}</div>
    <footer className="lw-ccard-foot"><small>{t("lawoss.chat_cards.form_hint")}</small>
      <button type="submit" className="lw-ccard-submit" disabled={!enabled}>{sent ? <Check aria-hidden size={14} /> : <ArrowUpRight aria-hidden size={14} />}
        {sent ? t("lawoss.chat_cards.inserted") : t("lawoss.chat_cards.form_submit")}</button>
    </footer>
  </form>;
}
