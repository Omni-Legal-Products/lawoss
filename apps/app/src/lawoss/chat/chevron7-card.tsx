/** @jsxImportSource react */
/**
 * LAWOSS spec 89: native cards for the Chevron7 MCP (the same server as the Codex and Claude Code
 * plugin). LAWOSS does not render the plugin's MCP Apps HTML; it draws the same API v1 envelope in
 * its own style. A: signatures (validate, inspect, a delivered job's verification). B: a signing job
 * (sign, job_get, job_cancel) with its steps. PDF/A check and conversion use the same card.
 * Buttons only insert a sentence into the message field (spec 88); the lawyer sends it.
 * Grouped by `components/chat/utils.ts`, rendered by `components/chat/message-list.tsx` (PATCHES.md).
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getToolName, isToolUIPart, type DynamicToolUIPart, type ToolUIPart, type UIMessage } from "ai";
import { AlertTriangle, BadgeCheck, ChevronDown, ChevronUp, FileSignature, FileText, MoreHorizontal, PenLine } from "lucide-react";
import { desktopBridge } from "@/app/lib/desktop";
import { isDesktopRuntime, isMacPlatform } from "@/app/utils";
import { useMessageList } from "@/components/chat/message-list-provider";
import type { Chevron7WatchResult } from "@legalwork/types/desktop-ipc";
import { t } from "@/i18n";
import "./chat-cards.css";
import "./chevron7-card.css";

type Part = ToolUIPart | DynamicToolUIPart;
type Json = Record<string, unknown>;
export type Chevron7Tool = "validate" | "inspect" | "sign" | "job_get" | "job_cancel" | "job_save" | "pdfa_check" | "pdfa_convert";
export type Chevron7Card = { tool: Chevron7Tool; ok: boolean; result: Json; error?: string; file?: string };

const TOOLS: readonly Chevron7Tool[] = ["validate", "inspect", "sign", "job_get", "job_cancel", "job_save", "pdfa_check", "pdfa_convert"];
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value : undefined;
const count = (value: unknown): number | undefined => Number.isInteger(value) && Number(value) >= 0 ? Number(value) : undefined;

/** `chevron7_validate`, `chevron7_chevron7_validate` (engine prefix) or the read-only server's name. */
export function chevron7ToolOf(name: string): Chevron7Tool | null {
  const match = /(?:^|[_.])chevron7_([a-z_]+)$/.exec(name);
  return TOOLS.find(item => item === match?.[1]) ?? null;
}

function envelopeOf(raw: unknown): Json | null {
  try {
    const value: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    return isRecord(value) && value.apiVersion === 1 && typeof value.ok === "boolean" ? value : null;
  } catch { return null; }
}

/** A Chevron7 card for a finished call with a valid API v1 envelope, else `null` (an ordinary step). */
export function chevron7CardOf(part: Part): Chevron7Card | null {
  const tool = chevron7ToolOf(getToolName(part));
  if (!tool) return null;
  const raw = part.state === "output-available" ? part.output : part.state === "output-error" ? part.errorText : undefined;
  const envelope = envelopeOf(raw);
  if (!envelope) return null;
  const input: unknown = part.input;
  const file = isRecord(input) ? text(input.file) : undefined;
  const failure = isRecord(envelope.error) ? envelope.error : undefined;
  // Chevron7 answers TIMEOUT when its app or background service does not respond; say what to do.
  const error = failure && text(failure.code) === "TIMEOUT" ? t("lawoss.chevron7_card.not_responding")
    : failure ? text(failure.message) ?? text(failure.code) : undefined;
  return { tool, ok: envelope.ok === true, result: isRecord(envelope.result) ? envelope.result : {}, error, file };
}

/** Calls about one signing job share a card that shows the latest state. */
export function chevron7JobId(part: Part): string | null {
  const card = chevron7CardOf(part);
  if (!card || !["sign", "job_get", "job_cancel", "job_save"].includes(card.tool)) return null;
  const input: unknown = part.input;
  return text(card.result.jobId) ?? (isRecord(input) ? text(input.jobId) ?? null : null);
}

const baseName = (path: string | undefined): string | undefined => path?.split("/").filter(Boolean).pop();

type Signature = { signer: string; role?: string; source?: string; state: string; qualified: boolean; format?: string;
  timestamp: boolean; qualifiedTimestamp: boolean; time?: string; signingTime?: string; stampTime?: string; authority?: string };
export type Proof = { tone: "good" | "bad" | "warn" | "muted"; verified: boolean; complete: boolean; signatures: Signature[]; summary: string };

/** The same reading as the plugin's card: QES only per signature, after a validation without error. */
export function chevron7Proof(check: Json): Proof {
  const verified = check.validationPerformed === true && !check.validationError;
  const list = (tree: unknown, source?: string): Signature[] => {
    if (!isRecord(tree)) return [];
    const own = Array.isArray(tree.signatures) ? tree.signatures.filter(isRecord).map(signature => {
      const [signer, role] = (text(signature.signerDisplayName) ?? t("lawoss.chevron7_card.unknown_signer")).split(/ (?=OPRÁVNENIE )/, 2);
      const stamp = isRecord(signature.signatureTimestamp) ? signature.signatureTimestamp : undefined;
      return { signer, role, source, state: verified ? text(signature.state) ?? "unknown" : "notValidated",
        qualified: verified && signature.certificateQualification === "QESIG" && signature.state === "valid",
        format: text(signature.format)?.replace("_BASELINE_", "-"), timestamp: signature.hasTimestamp === true,
        qualifiedTimestamp: verified && signature.hasQualifiedTimestamp === true, time: text(stamp?.time) ?? text(signature.signingTime),
        signingTime: text(signature.signingTime), stampTime: text(stamp?.time), authority: text(stamp?.authority) };
    }) : [];
    const nested = Array.isArray(tree.documents) ? tree.documents.filter(isRecord).flatMap(document => list(document.nested, text(document.name))) : [];
    return [...own, ...nested];
  };
  const signatures = list(check.tree);
  const total = count(check.signatureCount) ?? signatures.length;
  const unverified = count(check.unverifiedDocumentCount) ?? 0;
  const complete = verified && check.validationState === "valid" && unverified === 0 && total > 0 &&
    signatures.length === total && signatures.every(signature => signature.state === "valid");
  const invalid = check.validationState === "invalid" || signatures.some(signature => signature.state === "invalid");
  const unsigned = check.validationState === "unsigned" && !check.validationError && unverified === 0 && signatures.length === 0;
  const summary = unsigned ? t("lawoss.chevron7_card.unsigned")
    : complete ? t("lawoss.chevron7_card.all_valid", { count: total })
    : invalid ? t("lawoss.chevron7_card.invalid")
    : check.validationError ? t("lawoss.chevron7_card.validation_failed")
    : !verified ? t("lawoss.chevron7_card.not_validated", { count: total })
    : t("lawoss.chevron7_card.incomplete");
  return { tone: complete ? "good" : invalid ? "bad" : unsigned ? "muted" : "warn", verified, complete, signatures, summary };
}

type JobView = { step: number; tone: "info" | "good" | "bad" | "warn" | "muted"; title: string; detail: string; terminal: boolean };

export function chevron7Job(card: Chevron7Card): JobView {
  const state = text(card.result.state);
  if (!card.ok && !state) return { step: 0, tone: "bad", title: t("lawoss.chevron7_card.job_failed"), detail: card.error ?? t("lawoss.chevron7_card.check_app"), terminal: true };
  const delivered = isRecord(card.result.result) ? card.result.result : undefined;
  const verification = isRecord(delivered?.verification) ? delivered.verification : undefined;
  switch (state) {
    case "awaitingConfirmation": return { step: 1, tone: "info", title: t("lawoss.chevron7_card.awaiting"), detail: t("lawoss.chevron7_card.awaiting_detail"), terminal: false };
    case "signing": return { step: 1, tone: "info", title: t("lawoss.chevron7_card.signing"), detail: t("lawoss.chevron7_card.signing_detail"), terminal: false };
    case "cancelled": return { step: 0, tone: "muted", title: t("lawoss.chevron7_card.cancelled"), detail: t("lawoss.chevron7_card.cancelled_detail"), terminal: true };
    case "failed": return { step: 1, tone: "bad", title: t("lawoss.chevron7_card.job_failed"), detail: card.error ?? t("lawoss.chevron7_card.check_app"), terminal: true };
    case "completed": {
      const proof = verification ? chevron7Proof(verification) : undefined;
      return proof?.complete
        ? { step: 3, tone: "good", title: t("lawoss.chevron7_card.signed"), detail: proof.summary, terminal: true }
        : { step: 2, tone: "warn", title: t("lawoss.chevron7_card.saved"), detail: proof?.summary ?? t("lawoss.chevron7_card.saved_detail"), terminal: true };
    }
    default: return { step: 1, tone: "warn", title: t("lawoss.chevron7_card.uncertain"), detail: t("lawoss.chevron7_card.uncertain_detail"), terminal: true };
  }
}

/** The signed copy the host found and validated (spec 89), shown as the job's last step. */
export function chevron7WatchedJob(watch: Chevron7WatchResult | undefined): JobView | null {
  if (watch?.status !== "signed") return null;
  const check = watch.validation;
  if (check.status !== "validated") return { step: 2, tone: "warn", title: t("lawoss.chevron7_card.saved"), detail: t("lawoss.chevron7_card.saved_detail"), terminal: true };
  if (check.fullyValid) return { step: 3, tone: "good", title: t("lawoss.chevron7_card.signed"), detail: t("lawoss.chevron7_card.all_valid", { count: check.signatureCount }), terminal: true };
  const invalid = check.validationState === "invalid";
  return { step: 3, tone: invalid ? "bad" : "warn", title: t("lawoss.chevron7_card.saved"), detail: t(invalid ? "lawoss.chevron7_card.invalid" : "lawoss.chevron7_card.incomplete"), terminal: true };
}

/** The absolute output the assistant asked Chevron7 to write; LAWOSS watches only a PDF. */
export function chevron7SignOutput(part: Part | undefined): string | null {
  if (!part || chevron7ToolOf(getToolName(part)) !== "sign") return null;
  const input: unknown = part.input;
  const output = isRecord(input) ? text(input.output) : undefined;
  return output?.startsWith("/") && /\.pdf$/i.test(output) ? output : null;
}

type Tone = JobView["tone"];
type Action = { label: string; prompt: string };

/** Badge text for a signing job, from its step and tone (design E: one status label, top right). */
function jobBadge(job: JobView, state: string | undefined): string {
  if (job.tone === "good") return t("lawoss.chevron7_card.badge_valid");
  if (job.tone === "info") return t(state === "signing" ? "lawoss.chevron7_card.badge_signing" : "lawoss.chevron7_card.badge_waiting");
  if (job.tone === "muted") return t("lawoss.chevron7_card.badge_cancelled");
  if (job.tone === "bad") return t(job.step === 3 ? "lawoss.chevron7_card.badge_invalid" : "lawoss.chevron7_card.badge_failed");
  return t(job.step === 2 ? "lawoss.chevron7_card.badge_saved" : "lawoss.chevron7_card.badge_uncertain");
}

const signatureTone = (state: string): Tone => state === "valid" ? "good" : state === "invalid" ? "bad" : "warn";
const signatureBadge = (state: string) => t(state === "valid" ? "lawoss.chevron7_card.badge_valid" : state === "invalid" ? "lawoss.chevron7_card.badge_invalid"
  : state === "notValidated" ? "lawoss.chevron7_card.badge_unverified" : "lawoss.chevron7_card.badge_uncertain");
const untitled = (value: string) => value.replace(/\.$/, "");

/** `2026-12-19T16:08:42.120Z` → `19. 12. 2026 · 16:08:42 UTC`; other text stays as it is. */
export function chevron7Time(value: string | undefined): string | undefined {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?Z$/.exec(value) : null;
  return match ? `${Number(match[3])}. ${Number(match[2])}. ${match[1]} · ${match[4]} UTC` : value;
}

/** Buttons that write into the message field exist only in the last message, so older cards need no message list. */
function PromptButton({ action, primary }: { action: Action; primary?: boolean }) {
  const { setPrompt, readOnly } = useMessageList();
  if (readOnly) return null;
  return <button type="button" className="lw-c7-btn" data-primary={primary || undefined} title={action.prompt} onClick={() => setPrompt(action.prompt)}>{action.label}</button>;
}

function MoreMenu({ actions }: { actions: Action[] }) {
  const { setPrompt, readOnly } = useMessageList();
  const [open, setOpen] = useState(false);
  if (readOnly) return null;
  return <div className="lw-c7-more">
    <button type="button" className="lw-c7-dots" aria-label={t("lawoss.chevron7_card.more")} aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <MoreHorizontal aria-hidden size={18} /></button>
    {open ? <div className="lw-c7-menu" role="menu">{actions.map(action =>
      <button key={action.label} type="button" role="menuitem" title={action.prompt} onClick={() => { setPrompt(action.prompt); setOpen(false); }}>{action.label}</button>)}</div> : null}
  </div>;
}

function Top({ tone, icon, title, role, subtitle, badge }: { tone: Tone; icon: ReactNode; title: string; role?: string; subtitle?: ReactNode; badge?: string }) {
  return <div className="lw-c7-top" data-tone={tone}>
    <span className="lw-c7-icon">{icon}</span>
    <div className="lw-c7-text">
      <strong>{title}{role ? <small>{role}</small> : null}</strong>
      {subtitle ? <span>{subtitle}</span> : null}
    </div>
    {badge ? <b className="lw-c7-badge">{badge}</b> : null}
  </div>;
}

/** Design E: status blocks on top, then the file, `…` and one main action below a line. */
function Card({ tone, kicker, file, active, primary, menu = [], detail, children }: { tone: Tone; kicker: string; file?: string; active: boolean;
  primary?: Action; menu?: Action[]; detail?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const tools = active && (menu.length || primary);
  return <section className="lw-ccard lw-c7" data-active data-tone={tone} aria-label={`Chevron7 · ${kicker}`}>
    {children}
    {detail && open ? <div className="lw-c7-detail">{detail}</div> : null}
    {file || tools || detail ? <footer className="lw-c7-foot">
      <span className="lw-c7-file" title={file}><FileText aria-hidden size={15} /><span>{file ?? t("lawoss.chevron7_card.document")}</span></span>
      <div className="lw-c7-tools">
        {active && menu.length ? <MoreMenu actions={menu} /> : null}
        {detail ? <button type="button" className="lw-c7-btn lw-c7-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {t(open ? "lawoss.chevron7_card.collapse" : "lawoss.chevron7_card.detail")}{open ? <ChevronUp aria-hidden size={14} /> : <ChevronDown aria-hidden size={14} />}</button>
          : active && primary ? <PromptButton action={primary} primary /> : null}
      </div>
    </footer> : null}
  </section>;
}

function signatureSubtitle(signature: Signature): string {
  const stamp = signature.qualifiedTimestamp ? t("lawoss.chevron7_card.with_qts") : signature.timestamp ? t("lawoss.chevron7_card.with_stamp") : t("lawoss.chevron7_card.no_timestamp");
  return [signature.format, signature.qualified ? t("lawoss.chevron7_card.qes") : signature.state === "valid" ? t("lawoss.chevron7_card.not_qes") : undefined, stamp,
    signature.source ? t("lawoss.chevron7_card.inside", { name: signature.source }) : undefined].filter(Boolean).join(" · ");
}

function SignatureTops({ proof }: { proof: Proof }) {
  return <>{proof.signatures.map((signature, index) =>
    <Top key={index} tone={signatureTone(signature.state)} icon={signature.state === "valid" ? <BadgeCheck aria-hidden size={26} /> : <AlertTriangle aria-hidden size={24} />}
      title={signature.signer} role={signature.role} subtitle={signatureSubtitle(signature)} badge={signatureBadge(signature.state)} />)}</>;
}

function SignatureDetail({ proof }: { proof: Proof }) {
  return <>{proof.signatures.map((signature, index) => {
    const rows = [[t("lawoss.chevron7_card.signing_time"), chevron7Time(signature.signingTime)], [t("lawoss.chevron7_card.stamp_time"), chevron7Time(signature.stampTime)],
      [t("lawoss.chevron7_card.authority"), signature.authority],
      [t("lawoss.chevron7_card.qualification"), signature.qualified ? t("lawoss.chevron7_card.qes") : signature.state === "valid" ? t("lawoss.chevron7_card.not_qes") : undefined]]
      .filter((row): row is [string, string] => Boolean(row[1]));
    return <dl key={index} className="lw-c7-rows">{proof.signatures.length > 1 ? <dt className="lw-c7-who">{signature.signer}</dt> : null}
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
  })}<p className="lw-c7-note">{proof.summary}</p></>;
}

/** The saved copy, else the signed or checked document; a job_get call carries only the job ID. */
export function chevron7Name(card: Chevron7Card): string | undefined {
  const delivered = isRecord(card.result.result) ? card.result.result : undefined;
  const pathOf = (value: unknown) => isRecord(value) ? text(value.path) : text(value);
  const firstInput = Array.isArray(delivered?.inputs) ? delivered.inputs.find(isRecord) : undefined;
  return baseName(pathOf(card.result.output) ?? pathOf(delivered?.output))
    ?? (isRecord(card.result.input) ? text(card.result.input.name) : undefined)
    ?? text(firstInput?.name) ?? baseName(card.file);
}

const NOTIFIED_KEY = "lawoss.chevron7.notified";
const RECENT_MS = 15 * 60_000;

/** A native notification once per finished job, only while the result is fresh (not when reopening an old chat). */
export function shouldNotifyChevron7(card: Chevron7Card, now: number, seen: readonly string[]): string | null {
  const job = text(card.result.jobId);
  const state = text(card.result.state);
  const finished = Date.parse(text(card.result.finishedAt) ?? "");
  if (!job || !["completed", "failed", "outcomeUnknown"].includes(state ?? "") || seen.includes(job)) return null;
  return Number.isFinite(finished) && now - finished >= 0 && now - finished < RECENT_MS ? job : null;
}

function useChevron7Notification(card: Chevron7Card | null, title: string, body: string, enabled: boolean) {
  useEffect(() => {
    if (!enabled || !card || typeof window === "undefined") return;
    let seen: string[] = [];
    try { seen = JSON.parse(window.sessionStorage.getItem(NOTIFIED_KEY) ?? "[]"); } catch { seen = []; }
    const job = shouldNotifyChevron7(card, Date.now(), Array.isArray(seen) ? seen : []);
    if (!job) return;
    try { window.sessionStorage.setItem(NOTIFIED_KEY, JSON.stringify([...seen, job].slice(-50))); } catch { /* Private storage off. */ }
    if (typeof Notification === "function" && Notification.permission !== "denied") {
      try { new Notification(title, { body, silent: false }); } catch { /* Notifications unavailable. */ }
    }
  }, [card, title, body, enabled]);
}

/** Remember a job the host already announced, so the card does not notify about it again. */
function markNotified(job: string | undefined) {
  if (!job || typeof window === "undefined") return;
  try {
    const seen: unknown = JSON.parse(window.sessionStorage.getItem(NOTIFIED_KEY) ?? "[]");
    const list = Array.isArray(seen) ? seen.filter(item => typeof item === "string") : [];
    if (!list.includes(job)) window.sessionStorage.setItem(NOTIFIED_KEY, JSON.stringify([...list, job].slice(-50)));
  } catch { /* Private storage off. */ }
}

/**
 * Spec 89: while a signing request waits in Chevron7, the desktop host watches for the named copy in
 * the open client's folder, validates it with the Chevron7 CLI and posts the native notification.
 * The card then shows the saved and verified state without asking the assistant.
 */
function WatchedChevron7Card({ card, output }: { card: Chevron7Card; output: string }) {
  const { workspaceId, legalworkClient } = useMessageList();
  const cache = useQueryClient();
  const serverUrl = legalworkClient?.baseUrl;
  const watch = useQuery({
    queryKey: ["lawoss", "chevron7", "watch", workspaceId, serverUrl, output] as const,
    queryFn: async () => {
      const result = await desktopBridge.chevron7WatchSigned({ workspaceId, serverUrl: serverUrl ?? "", file: output });
      if (result.status === "signed") {
        markNotified(text(card.result.jobId));
        void cache.invalidateQueries({ queryKey: ["workspace-files", workspaceId, serverUrl] });
      }
      return result;
    },
    enabled: Boolean(workspaceId && serverUrl),
    staleTime: Infinity,
    gcTime: 60 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  return <Chevron7CardView card={card} active watched={watch.data} watching={watch.isFetching} />;
}

/** One signing job across the whole chat: the assistant often calls sign and job_get in separate steps. */
export type Chevron7JobEntry = { output?: string; file?: string; latest: string; current: boolean };

/**
 * Signing jobs of the conversation by jobId: the sign call's output and file, the latest card's call id
 * and whether that card belongs to the last turn (after the last user message), where LAWOSS still watches.
 */
export function chevron7Jobs(messages: readonly Pick<UIMessage, "role" | "parts">[]): Map<string, Chevron7JobEntry> {
  const jobs = new Map<string, Chevron7JobEntry>();
  const lastUser = messages.findLastIndex(message => message.role === "user");
  messages.forEach((message, index) => {
    for (const part of message.parts) {
      if (!isToolUIPart(part)) continue;
      const job = chevron7JobId(part);
      if (!job) continue;
      const input: unknown = part.input;
      const previous = jobs.get(job);
      jobs.set(job, { output: chevron7SignOutput(part) ?? previous?.output, file: previous?.file ?? (isRecord(input) ? text(input.file) : undefined),
        latest: part.toolCallId, current: index > lastUser });
    }
  });
  return jobs;
}

const Chevron7JobsContext = createContext<Map<string, Chevron7JobEntry>>(new Map());
export const Chevron7JobsProvider = Chevron7JobsContext.Provider;

export function Chevron7ChatCard({ part, origin, active }: { part: Part; origin?: Part; active: boolean }) {
  const jobs = useContext(Chevron7JobsContext);
  const found = chevron7CardOf(part);
  const job = chevron7JobId(part);
  const entry = job ? jobs.get(job) : undefined;
  // A later step already shows this job's newer state.
  if (entry && entry.latest !== part.toolCallId) return null;
  const card = found && !found.file && entry?.file ? { ...found, file: entry.file } : found;
  const now = active || Boolean(entry?.current);
  const output = chevron7SignOutput(origin) ?? chevron7SignOutput(part) ?? entry?.output ?? null;
  const live = card && output && now && !chevron7Job(card).terminal && !["pdfa_check", "pdfa_convert", "validate", "inspect"].includes(card.tool) &&
    isDesktopRuntime() && isMacPlatform();
  if (card && output && live) return <WatchedChevron7Card card={card} output={output} />;
  return <Chevron7CardView card={card} active={now} />;
}

function Chevron7CardView({ card, active, watched, watching = false }: { card: Chevron7Card | null; active: boolean; watched?: Chevron7WatchResult; watching?: boolean }) {
  const found = chevron7WatchedJob(watched);
  const signing = card && !["pdfa_check", "pdfa_convert", "validate", "inspect"].includes(card.tool) ? found ?? chevron7Job(card) : null;
  useChevron7Notification(card, `Chevron7 · ${card ? chevron7Name(card) ?? t("lawoss.chevron7_card.document") : ""}`,
    signing ? `${signing.title} ${signing.detail}` : "", Boolean(signing?.terminal) && !found && active);
  if (!card) return null;
  const name = chevron7Name(card);
  const subject = name ?? t("lawoss.chevron7_card.document");
  const sign = { label: t("lawoss.chevron7_card.sign"), prompt: t("lawoss.chevron7_card.prompt_sign", { name: subject }) };
  const validate = { label: t("lawoss.chevron7_card.validate"), prompt: t("lawoss.chevron7_card.prompt_validate", { name: subject }) };
  const pdfa = { label: t("lawoss.chevron7_card.make_pdfa"), prompt: t("lawoss.chevron7_card.prompt_pdfa", { name: subject }) };

  if (card.tool === "pdfa_check" || card.tool === "pdfa_convert") {
    const good = card.ok && card.result.matches2b === true;
    const pages = count(card.result.pages);
    const facts = [pages === undefined ? undefined : t("lawoss.chevron7_card.pages", { count: pages }),
      card.result.signed === true ? t("lawoss.chevron7_card.has_signature") : undefined,
      card.result.unchanged === true ? t("lawoss.chevron7_card.unchanged") : undefined].filter(Boolean).join(" · ");
    const tone: Tone = good ? "good" : card.ok ? "warn" : "bad";
    return <Card tone={tone} kicker={t("lawoss.chevron7_card.pdfa_check")} file={name} active={active}
      primary={card.tool === "pdfa_convert" && good ? { label: t("lawoss.chevron7_card.sign_copy"), prompt: sign.prompt }
        : card.tool === "pdfa_check" && card.ok && !good ? { label: t("lawoss.chevron7_card.convert"), prompt: pdfa.prompt } : undefined}
      menu={[sign, validate]}>
      <Top tone={tone} icon={<FileText aria-hidden size={26} />} title={t(card.tool === "pdfa_convert" ? "lawoss.chevron7_card.pdfa_copy" : "lawoss.chevron7_card.pdfa_check")}
        subtitle={!card.ok ? card.error ?? t("lawoss.chevron7_card.check_app") : facts || undefined}
        badge={t(!card.ok ? "lawoss.chevron7_card.badge_failed" : good ? "lawoss.chevron7_card.badge_pass" : "lawoss.chevron7_card.badge_fail")} />
    </Card>;
  }

  if (card.tool === "validate" || card.tool === "inspect") {
    const menu = card.tool === "inspect" ? [sign, validate, pdfa] : [sign, pdfa];
    if (!card.ok) return <Card tone="bad" kicker={t("lawoss.chevron7_card.signatures")} file={name} active={active} primary={validate} menu={[sign, pdfa]}>
      <Top tone="bad" icon={<AlertTriangle aria-hidden size={24} />} title={t("lawoss.chevron7_card.signatures")}
        subtitle={card.error ?? t("lawoss.chevron7_card.validation_failed")} badge={t("lawoss.chevron7_card.badge_failed")} />
    </Card>;
    const proof = chevron7Proof(card.result);
    if (!proof.signatures.length) return <Card tone={proof.tone} kicker={t("lawoss.chevron7_card.signatures")} file={name} active={active} primary={sign} menu={[pdfa]}>
      <Top tone={proof.tone} icon={<FileText aria-hidden size={26} />} title={t("lawoss.chevron7_card.no_signature")} subtitle={proof.summary}
        badge={t(proof.tone === "muted" ? "lawoss.chevron7_card.badge_unsigned" : "lawoss.chevron7_card.badge_uncertain")} />
    </Card>;
    return <Card tone={proof.tone} kicker={t("lawoss.chevron7_card.signatures")} file={name} active={active} menu={menu} detail={<SignatureDetail proof={proof} />}>
      <SignatureTops proof={proof} />
    </Card>;
  }

  const own = chevron7Job(card);
  const job = found ?? (watching && !own.terminal ? { ...own, detail: `${own.detail} ${t("lawoss.chevron7_card.watching")}` } : own);
  const delivered = isRecord(card.result.result) ? card.result.result : undefined;
  const verification = isRecord(delivered?.verification) ? chevron7Proof(delivered.verification) : undefined;
  const file = watched?.status === "signed" ? baseName(watched.output) ?? name : name;
  const state = text(card.result.state);
  const primary = !job.terminal ? { label: t("lawoss.chevron7_card.refresh"), prompt: t("lawoss.chevron7_card.prompt_status", { name: subject }) }
    : job.tone === "warn" && job.step === 1 ? { label: t("lawoss.chevron7_card.check"), prompt: t("lawoss.chevron7_card.prompt_status", { name: subject }) }
    : job.tone === "warn" ? validate : undefined;
  const menu = !job.terminal ? [{ label: t("lawoss.chevron7_card.cancel"), prompt: t("lawoss.chevron7_card.prompt_cancel", { name: subject }) }]
    : job.tone === "good" ? [validate, pdfa] : [];
  if (!found && verification?.signatures.length && job.terminal)
    return <Card tone={job.tone} kicker={t("lawoss.chevron7_card.signing_request")} file={file} active={active} menu={menu} detail={<SignatureDetail proof={verification} />}>
      <SignatureTops proof={verification} />
    </Card>;
  return <Card tone={job.tone} kicker={t("lawoss.chevron7_card.signing_request")} file={file} active={active} primary={primary} menu={menu}>
    <Top tone={job.tone} icon={job.tone === "good" ? <BadgeCheck aria-hidden size={26} /> : job.tone === "info" ? <PenLine aria-hidden size={24} />
      : job.terminal && job.tone !== "warn" ? <AlertTriangle aria-hidden size={24} /> : <FileSignature aria-hidden size={24} />}
      title={untitled(job.title)} subtitle={job.detail} badge={jobBadge(job, state)} />
  </Card>;
}
