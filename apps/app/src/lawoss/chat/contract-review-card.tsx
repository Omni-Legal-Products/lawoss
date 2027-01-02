/** @jsxImportSource react */
/**
 * LAWOSS návrh č. 100: kontrola jednej zmluvy. Citáty zo zmluvy a zo zákona overila appka v nástroji `lawoss_contract_review`,
 * karta ich len ukáže. Vybrané zmeny zapíše sama do kópie so sledovanými zmenami, až po potvrdení na karte.
 */
import { useId, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Copy, FilePen, TriangleAlert } from "lucide-react";
import {
  CONTRACT_FINDING_KINDS,
  ContractReviewSchema,
  changeParts,
  contractCounts,
  contractWritable,
  type ContractFinding,
  type ContractFindingKind,
  type ContractReview,
} from "@legalwork/types/lawoss-contract-review";
import { parseSourceCitation } from "@legalwork/types/lawoss-source-citation";
import { useMessageList } from "@/components/chat/message-list-provider";
import { t } from "@/i18n";
import { formatUiDate } from "@/lawoss/i18n/format-date";
import { classifyOpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { useDocumentRuntime } from "@/react-app/domains/session/artifacts/document-runtime";
import { useRequestPanelTab } from "@/react-app/domains/session/panel/panel-tab-destination";
import { freeCopyPath, showInWord, writeContractCopy, type WrittenCopy } from "./contract-review-write";
import { formatDay } from "./source-citations";
import { legalSourceTab } from "./source-tab";
import "./chat-cards.css";
import "./contract-review-card.css";

export type ContractReviewCardData = { kind: "contract-review"; review: ContractReview };

/** Karta len z overeného výstupu; vrátené nálezy ostávajú bežným riadkom nástroja. */
export function contractReviewCardOf(output: unknown): ContractReviewCardData | null {
  try {
    const value: unknown = typeof output === "string" ? JSON.parse(output) : output;
    if (!value || typeof value !== "object" || !("ok" in value) || value.ok !== true) return null;
    const parsed = ContractReviewSchema.safeParse(value);
    return parsed.success ? { kind: "contract-review", review: parsed.data } : null;
  } catch { return null; }
}

const KIND: Record<ContractFindingKind, () => string> = {
  conflict: () => t("lawoss.contract_review.kind_conflict"),
  risk: () => t("lawoss.contract_review.kind_risk"),
  missing: () => t("lawoss.contract_review.kind_missing"),
};
const LAW: Record<ContractReview["law"], () => string> = {
  sk: () => t("lawoss.contract_review.law_sk"),
  cz: () => t("lawoss.contract_review.law_cz"),
};
const fileName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path;

/** Nadpis povie najvážnejší nález; prázdny výsledok nikdy neznie ako „zmluva je v poriadku“. */
export function contractHeadline(review: Pick<ContractReview, "findings">): string {
  const [first] = review.findings;
  return first ? first.title : t("lawoss.contract_review.head_none");
}

/** Čo sa prečítalo a čo nie. */
export function contractCoverage(review: Pick<ContractReview, "read" | "format" | "missingAttachments">): string[] {
  const { read } = review;
  const size = read.pages ? t("lawoss.contract_review.pages", { count: read.pages }) : t("lawoss.contract_review.paragraphs", { count: read.paragraphs });
  return [
    t(read.complete ? "lawoss.contract_review.read_all" : "lawoss.contract_review.read_part", { size }),
    ...(read.unreadPages.length ? [t("lawoss.contract_review.unread_pages", { pages: read.unreadPages.join(", ") })] : []),
    ...(!read.complete && review.format === "docx" ? [t("lawoss.contract_review.read_part_word")] : []),
    ...(review.missingAttachments.length ? [t("lawoss.contract_review.attachments", { names: review.missingAttachments.join(", ") })] : []),
  ];
}

/** Pripomienky pre protistranu: bod, súčasné a žiadané znenie, neutrálne odôvodnenie. Dôvody a protiargumenty ostávajú vnútri. */
export function contractComments(review: Pick<ContractReview, "path">, findings: readonly ContractFinding[]): string {
  return [
    t("lawoss.contract_review.comments_title", { file: fileName(review.path) }),
    ...findings.map((finding, index) => [
      `${index + 1}. ${[finding.clause, finding.title].filter(Boolean).join(": ")}`,
      ...(finding.kind !== "missing" && finding.quote ? [t("lawoss.contract_review.comments_now", { text: finding.quote })] : []),
      ...(finding.proposal ? [t(finding.kind === "missing" ? "lawoss.contract_review.comments_add" : "lawoss.contract_review.comments_change", { text: finding.proposal })] : []),
      ...(finding.comment ? [t("lawoss.contract_review.comments_reason", { text: finding.comment })] : []),
    ].join("\n")),
  ].join("\n\n");
}

/** Komentár ku zmene v kópii: ustanovenie, jeho znenie a deň kontroly. Bez dôvodov, lebo kópia ide protistrane. */
export function contractLawNote(finding: Pick<ContractFinding, "law">): string | null {
  const notes = finding.law.flatMap((law) => {
    const target = parseSourceCitation(law.href);
    if (!law.verified || !law.checkedAt || !target?.date) return [];
    const values = { law: law.label, date: formatDay(target.date), portal: target.jurisdiction === "cz" ? "e-Sbírka" : "Slov-Lex", checked: formatUiDate(law.checkedAt) };
    return [law.effectiveFrom ? t("lawoss.contract_review.law_note_from", { ...values, from: formatDay(law.effectiveFrom) }) : t("lawoss.contract_review.law_note", values)];
  });
  return notes.length ? [...new Set(notes)].join("\n") : null;
}

/** Do pripomienok patrí len nález, z ktorého vyplýva požiadavka. */
const hasComment = (finding: ContractFinding): boolean => finding.proposal !== null || finding.comment !== null;

type Writing = { step: "idle" } | { step: "confirm"; copy: string } | { step: "busy" } | { step: "done"; result: WrittenCopy } | { step: "failed" };

export function ContractReviewCard({ review }: { review: ContractReview }) {
  const { legalworkClient, workspaceId, sessionId, setPrompt, readOnly } = useMessageList();
  const runtime = useDocumentRuntime();
  const openTab = useRequestPanelTab();
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set(review.findings.filter((item) => item.kind !== "missing" && hasComment(item)).map((item) => item.n)));
  const [writing, setWriting] = useState<Writing>({ step: "idle" });
  const [comments, setComments] = useState<"copied" | "inserted" | null>(null);
  const [showComments, setShowComments] = useState(false);
  const counts = contractCounts(review.findings);
  const selected = review.findings.filter((item) => picked.has(item.n));
  const writable = selected.filter((item) => contractWritable(review, item));
  const pick = (n: number) => {
    setPicked((current) => { const next = new Set(current); if (!next.delete(n)) next.add(n); return next; });
    setComments(null);
    setWriting((current) => current.step === "confirm" ? { step: "idle" } : current);
  };

  const openContract = (finding: ContractFinding | null) => {
    const tab = () => openTab({
      id: `file:${review.path}`, type: "artifact", label: fileName(review.path), value: review.path, preview: classifyOpenTarget(fileName(review.path), "file"),
      ...(finding?.page ? { sourcePage: finding.page, sourcePageAt: Date.now() } : {}),
    }, { besideChat: true });
    if (review.format === "docx" && runtime) void showInWord(runtime, sessionId, review.path, finding?.quote ?? null).catch(tab);
    else tab();
  };
  const prepare = async () => {
    if (!legalworkClient) return;
    setWriting({ step: "busy" });
    try {
      const copy = await freeCopyPath(review.path, async (path) => (await legalworkClient.statWorkspaceFile(workspaceId, path)).exists);
      setWriting({ step: "confirm", copy });
    } catch { setWriting({ step: "failed" }); }
  };
  const write = async (copy: string) => {
    if (!runtime) return;
    setWriting({ step: "busy" });
    try { setWriting({ step: "done", result: await writeContractCopy(runtime, sessionId, review, writable, copy, contractLawNote) }); }
    catch { setWriting({ step: "failed" }); }
  };

  const text = contractComments(review, selected.filter(hasComment));
  return <section className="lw-ccard lw-cr" data-active aria-label={t("lawoss.contract_review.card")}>
    <header className="lw-cr-head">
      <p><button type="button" className="lw-cr-link" onClick={() => openContract(null)}>{fileName(review.path)}</button>
        {" · "}{t("lawoss.contract_review.client", { client: review.client })}{" · "}{t("lawoss.contract_review.law_on", { law: LAW[review.law](), date: formatUiDate(`${review.date}T12:00:00`) })}</p>
      <h3>{contractHeadline(review)}</h3>
      {review.findings.length > 0 && <div className="lw-cr-counts">{CONTRACT_FINDING_KINDS.filter((kind) => counts[kind] > 0).map((kind) =>
        <span key={kind} className="lw-cr-pill" data-kind={kind}>{KIND[kind]()} <b>{counts[kind]}</b></span>)}</div>}
    </header>
    {review.findings.length > 0 && <ul className="lw-cr-rows">{review.findings.map((finding, index) =>
      <FindingRow key={finding.n} finding={finding} startOpen={index === 0} picked={picked.has(finding.n)} readOnly={readOnly} onPick={() => pick(finding.n)} onOpen={() => openContract(finding)}
        writtenAs={writing.step !== "done" ? null : writing.result.written.includes(finding.n) ? "written" : writing.result.skipped.includes(finding.n) ? "skipped" : null} />)}</ul>}
    <footer className="lw-cr-foot">
      {!readOnly && review.findings.length > 0 && (writing.step === "confirm"
        ? <div className="lw-cr-confirm" role="group" aria-label={t("lawoss.contract_review.confirm_title")}>
          <p><b>{t("lawoss.contract_review.confirm_title")}</b> {t("lawoss.contract_review.confirm_text", { copy: fileName(writing.copy), count: writable.length })}{writable.some(contractLawNote) && ` ${t("lawoss.contract_review.confirm_law")}`}</p>
          <button type="button" className="lw-ccard-submit" onClick={() => void write(writing.copy)}><Check aria-hidden size={14} />{t("lawoss.contract_review.confirm_yes")}</button>
          <button type="button" className="lw-cr-second" onClick={() => setWriting({ step: "idle" })}>{t("lawoss.contract_review.confirm_no")}</button>
        </div>
        : <>
          {review.format === "docx" && runtime && legalworkClient && <button type="button" className="lw-ccard-submit" disabled={writing.step === "busy" || writable.length === 0} onClick={() => void prepare()}>
            <FilePen aria-hidden size={14} />{writing.step === "busy" ? t("lawoss.contract_review.writing") : t("lawoss.contract_review.write", { count: writable.length })}</button>}
          <button type="button" className="lw-cr-second" aria-expanded={showComments} disabled={!showComments && !selected.some(hasComment)} onClick={() => setShowComments((open) => !open)}>
            {t("lawoss.contract_review.comments")}<ChevronDown aria-hidden size={14} data-open={showComments || undefined} /></button>
        </>)}
      {writing.step === "done" && <p className="lw-cr-result" role="status">
        <Check aria-hidden size={14} />{t("lawoss.contract_review.written", { count: writing.result.written.length, copy: fileName(writing.result.path) })}
        {writing.result.skipped.length > 0 && ` ${t("lawoss.contract_review.skipped", { items: review.findings.filter((item) => writing.result.skipped.includes(item.n)).map((item) => item.clause ?? item.title).join(", ") })}`}
        {writing.result.undated.length > 0 && ` ${t("lawoss.contract_review.undated", { items: review.findings.filter((item) => writing.result.undated.includes(item.n)).map((item) => item.clause ?? item.title).join(", ") })}`}
      </p>}
      {writing.step === "failed" && <p className="lw-cr-result" role="alert" data-failed><TriangleAlert aria-hidden size={14} />{t("lawoss.contract_review.write_failed")}</p>}
      {showComments && <div className="lw-cr-comments">
        <pre>{text}</pre>
        {!readOnly && <button type="button" className="lw-cr-second" onClick={() => { setPrompt(`${t("lawoss.contract_review.comments_prompt")}\n\n${text}`); setComments("inserted"); }}>
          {comments === "inserted" ? <Check aria-hidden size={14} /> : <ArrowUpRight aria-hidden size={14} />}{comments === "inserted" ? t("lawoss.chat_cards.inserted") : t("lawoss.chat_cards.form_submit")}</button>}
        <button type="button" className="lw-cr-second" onClick={() => void navigator.clipboard.writeText(text).then(() => setComments("copied"), () => setComments(null))}>
          {comments === "copied" ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}{comments === "copied" ? t("lawoss.contract_review.copied") : t("lawoss.contract_review.copy")}</button>
        <small>{t("lawoss.contract_review.comments_note")}</small>
      </div>}
      <small>{contractCoverage(review).join(" ")} {t("lawoss.contract_review.not_verdict")}</small>
    </footer>
  </section>;
}

function FindingRow({ finding, startOpen, picked, readOnly, onPick, onOpen, writtenAs }: {
  finding: ContractFinding; startOpen: boolean; picked: boolean; readOnly?: boolean; onPick: () => void; onOpen: () => void; writtenAs: "written" | "skipped" | null;
}) {
  const id = useId();
  const [open, setOpen] = useState(startOpen);
  const openTab = useRequestPanelTab();
  const change = finding.proposal && finding.quote && finding.kind !== "missing" ? changeParts(finding.quote, finding.proposal) : null;
  const place = [finding.clause, finding.page ? t("lawoss.contract_review.page", { page: finding.page }) : null].filter(Boolean).join(", ");
  return <li data-open={open || undefined}>
    {!readOnly && <input type="checkbox" checked={picked} disabled={!hasComment(finding)} onChange={onPick} aria-label={t("lawoss.contract_review.pick", { title: finding.title })} />}
    <button type="button" className="lw-cr-title" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
      <b>{finding.title}</b><ChevronDown aria-hidden size={14} data-open={open || undefined} /></button>
    <span className="lw-cr-pill" data-kind={finding.kind}>{KIND[finding.kind]()}</span>
    <small>{finding.quote ? <button type="button" className="lw-cr-link" onClick={onOpen}>{place || t("lawoss.contract_review.open_clause")}</button> : place}
      {finding.kind === "missing" && `${finding.quote || place ? " · " : ""}${t("lawoss.contract_review.missing_note")}`}
      {writtenAs === "written" && <span data-written> · {t("lawoss.contract_review.row_written")}</span>}
      {writtenAs === "skipped" && <span data-skipped> · {t("lawoss.contract_review.row_skipped")}</span>}</small>
    {open && <div className="lw-cr-more" id={id}>
      <p>{finding.reason}</p>
      {finding.law.map((law) => {
        const target = parseSourceCitation(law.href);
        return <p key={law.href + law.quote} className="lw-cr-law" data-unverified={!law.verified || undefined}>
          {target ? <button type="button" className="lw-cr-link" onClick={() => openTab(legalSourceTab(target, law.label, law.quote), { preview: true, besideChat: true })}>{law.label}</button> : law.label}
          {": "}<q>{law.quote}</q></p>;
      })}
      {finding.counterargument && <p className="lw-cr-counter">{t("lawoss.contract_review.counterargument")}: {finding.counterargument}</p>}
      {change ? <p className="lw-cr-change">{change.head}{change.before && <del>{change.before}</del>}{change.before && change.after && " "}{change.after && <ins>{change.after}</ins>}{change.tail}</p>
        : finding.proposal ? <p className="lw-cr-change"><ins>{finding.proposal}</ins></p>
          : finding.quote && <p className="lw-cr-change"><q>{finding.quote}</q></p>}
      <span className="lw-cr-checks">
        {finding.quote && <span data-ok><Check aria-hidden size={13} />{t("lawoss.contract_review.quote_ok")}</span>}
        {finding.law.some((law) => law.verified) && <span data-ok><Check aria-hidden size={13} />{t("lawoss.contract_review.law_ok")}</span>}
        {finding.lawUnverified && <span><TriangleAlert aria-hidden size={13} />{t("lawoss.contract_review.law_unverified")}</span>}
      </span>
    </div>}
  </li>;
}
