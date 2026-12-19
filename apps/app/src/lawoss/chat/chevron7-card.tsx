/** @jsxImportSource react */
/**
 * LAWOSS spec 89: native cards for the Chevron7 MCP (the same server as the Codex and Claude Code
 * plugin). LAWOSS does not render the plugin's MCP Apps HTML; it draws the same API v1 envelope in
 * its own style. A: signatures (validate, inspect, a delivered job's verification). B: a signing job
 * (sign, job_get, job_cancel) with its steps. PDF/A check and conversion use the same card.
 * Buttons only insert a sentence into the message field (spec 88); the lawyer sends it.
 * Grouped by `components/chat/utils.ts`, rendered by `components/chat/message-list.tsx` (PATCHES.md).
 */
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getToolName, type DynamicToolUIPart, type ToolUIPart } from "ai";
import { AlertTriangle, ArrowUpRight, Check, Clock, FileCheck2, FileSignature, PenLine, ShieldCheck } from "lucide-react";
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
  const error = isRecord(envelope.error) ? text(envelope.error.message) ?? text(envelope.error.code) : undefined;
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
  timestamp: boolean; qualifiedTimestamp: boolean; time?: string };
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
        qualifiedTimestamp: verified && signature.hasQualifiedTimestamp === true, time: text(stamp?.time) ?? text(signature.signingTime) };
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

const STEPS = [
  { id: "prepared", label: "lawoss.chevron7_card.step_prepared" },
  { id: "confirm", label: "lawoss.chevron7_card.step_confirm" },
  { id: "saved", label: "lawoss.chevron7_card.step_saved" },
  { id: "verified", label: "lawoss.chevron7_card.step_verified" },
] as const;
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

type Action = { label: string; prompt: string; primary?: boolean };

/** Buttons exist only in the last message, so older cards and tests need no message list. */
function Actions({ actions, active }: { actions: Action[]; active: boolean }) {
  return active && actions.length ? <ActiveActions actions={actions} /> : null;
}

function ActiveActions({ actions }: { actions: Action[] }) {
  const { setPrompt, readOnly } = useMessageList();
  const [picked, setPicked] = useState<number | null>(null);
  if (readOnly) return null;
  return <div className="lw-c7-actions">{actions.map((action, index) =>
    <button key={action.label} type="button" className="lw-c7-action" data-primary={action.primary || undefined} data-picked={picked === index || undefined}
      title={action.prompt} onClick={() => { setPrompt(action.prompt); setPicked(index); }}>
      {picked === index ? <Check aria-hidden size={13} /> : null}{action.label}{picked === index ? null : <ArrowUpRight aria-hidden size={13} />}
    </button>)}</div>;
}

function Shell({ tone, icon, kicker, name, children }: { tone: string; icon: ReactNode; kicker: string; name?: string; children: ReactNode }) {
  return <section className="lw-ccard lw-c7" data-active data-tone={tone} aria-label={`Chevron7 · ${kicker}`}>
    <header className="lw-c7-head">
      <span className="lw-c7-icon">{icon}</span>
      <div className="lw-c7-title"><small>Chevron7 · {kicker}</small>{name ? <strong title={name}>{name}</strong> : null}</div>
    </header>
    {children}
  </section>;
}

function ProofBody({ proof, summary = true }: { proof: Proof; summary?: boolean }) {
  return <>
    {summary ? <p className="lw-c7-summary">{proof.summary}</p> : null}
    {proof.signatures.length ? <ul className="lw-c7-signers">{proof.signatures.map((signature, index) =>
      <li key={index} className="lw-c7-signer" data-state={signature.state}>
        <div className="lw-c7-who"><span>{signature.signer}</span>{signature.role ? <small>{signature.role}</small> : null}
          <b className="lw-c7-badge">{t(signature.state === "valid" ? "lawoss.chevron7_card.state_valid" : signature.state === "invalid" ? "lawoss.chevron7_card.state_invalid"
            : signature.state === "notValidated" ? "lawoss.chevron7_card.state_not_validated" : "lawoss.chevron7_card.state_uncertain")}</b></div>
        <div className="lw-c7-chips">
          {signature.qualified ? <span data-good>{t("lawoss.chevron7_card.qes")}</span> : signature.state === "valid" ? <span data-warn>{t("lawoss.chevron7_card.not_qes")}</span> : null}
          {signature.qualifiedTimestamp ? <span data-good>{t("lawoss.chevron7_card.qts")}</span>
            : signature.timestamp ? <span>{t("lawoss.chevron7_card.timestamp")}</span> : <span data-warn>{t("lawoss.chevron7_card.no_timestamp")}</span>}
          {signature.format ? <span>{signature.format}</span> : null}
          {signature.source ? <span>{t("lawoss.chevron7_card.inside", { name: signature.source })}</span> : null}
          {signature.time ? <span>{signature.time.replace("T", " ").replace(/(\.\d+)?Z$/, " UTC")}</span> : null}
        </div>
      </li>)}</ul> : null}
  </>;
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

export function Chevron7ChatCard({ part, origin, active }: { part: Part; origin?: Part; active: boolean }) {
  const card = chevron7CardOf(part);
  const output = chevron7SignOutput(origin) ?? chevron7SignOutput(part);
  const live = card && output && active && !chevron7Job(card).terminal && !["pdfa_check", "pdfa_convert", "validate", "inspect"].includes(card.tool) &&
    isDesktopRuntime() && isMacPlatform();
  if (card && output && live) return <WatchedChevron7Card card={card} output={output} />;
  return <Chevron7CardView card={card} active={active} />;
}

function Chevron7CardView({ card, active, watched, watching = false }: { card: Chevron7Card | null; active: boolean; watched?: Chevron7WatchResult; watching?: boolean }) {
  const found = chevron7WatchedJob(watched);
  const signing = card && !["pdfa_check", "pdfa_convert", "validate", "inspect"].includes(card.tool) ? found ?? chevron7Job(card) : null;
  useChevron7Notification(card, `Chevron7 · ${card ? chevron7Name(card) ?? t("lawoss.chevron7_card.document") : ""}`,
    signing ? `${signing.title} ${signing.detail}` : "", Boolean(signing?.terminal) && !found && active);
  if (!card) return null;
  const name = chevron7Name(card);
  const subject = name ?? t("lawoss.chevron7_card.document");

  if (card.tool === "pdfa_check" || card.tool === "pdfa_convert") {
    const good = card.ok && card.result.matches2b === true;
    const pages = count(card.result.pages);
    const facts = [pages === undefined ? undefined : t("lawoss.chevron7_card.pages", { count: pages }),
      card.result.signed === true ? t("lawoss.chevron7_card.has_signature") : undefined,
      card.result.unchanged === true ? t("lawoss.chevron7_card.unchanged") : undefined].filter(Boolean);
    return <Shell tone={good ? "good" : card.ok ? "warn" : "bad"} icon={<FileCheck2 aria-hidden size={16} />} kicker={t(card.tool === "pdfa_convert" ? "lawoss.chevron7_card.pdfa_copy" : "lawoss.chevron7_card.pdfa_check")} name={name}>
      <p className="lw-c7-summary">{!card.ok ? card.error ?? t("lawoss.chevron7_card.check_app") : good ? t("lawoss.chevron7_card.pdfa_ok") : t("lawoss.chevron7_card.pdfa_no")}</p>
      {facts.length ? <div className="lw-c7-chips">{facts.map(fact => <span key={fact}>{fact}</span>)}</div> : null}
      <Actions active={active} actions={card.tool === "pdfa_convert" && good ? [{ label: t("lawoss.chevron7_card.sign_copy"), prompt: t("lawoss.chevron7_card.prompt_sign", { name: subject }), primary: true }]
        : card.tool === "pdfa_check" && card.ok && !good ? [{ label: t("lawoss.chevron7_card.make_pdfa"), prompt: t("lawoss.chevron7_card.prompt_pdfa", { name: subject }) }] : []} />
    </Shell>;
  }

  if (card.tool === "validate" || card.tool === "inspect") {
    if (!card.ok) return <Shell tone="bad" icon={<AlertTriangle aria-hidden size={16} />} kicker={t("lawoss.chevron7_card.signatures")} name={name}>
      <p className="lw-c7-summary">{card.error ?? t("lawoss.chevron7_card.validation_failed")}</p></Shell>;
    const proof = chevron7Proof(card.result);
    return <Shell tone={proof.tone} icon={proof.complete ? <ShieldCheck aria-hidden size={16} /> : <PenLine aria-hidden size={16} />} kicker={t("lawoss.chevron7_card.signatures")} name={name}>
      <ProofBody proof={proof} />
      <Actions active={active} actions={[
        { label: t("lawoss.chevron7_card.sign"), prompt: t("lawoss.chevron7_card.prompt_sign", { name: subject }), primary: true },
        ...(card.tool === "inspect" ? [{ label: t("lawoss.chevron7_card.validate"), prompt: t("lawoss.chevron7_card.prompt_validate", { name: subject }) }] : []),
        { label: t("lawoss.chevron7_card.make_pdfa"), prompt: t("lawoss.chevron7_card.prompt_pdfa", { name: subject }) },
      ]} />
    </Shell>;
  }

  const ownJob = chevron7Job(card);
  const job = found ?? (watching && !ownJob.terminal ? { ...ownJob, detail: `${ownJob.detail} ${t("lawoss.chevron7_card.watching")}` } : ownJob);
  const delivered = isRecord(card.result.result) ? card.result.result : undefined;
  const verification = isRecord(delivered?.verification) ? chevron7Proof(delivered.verification) : undefined;
  return <Shell tone={job.tone} icon={job.tone === "good" ? <ShieldCheck aria-hidden size={16} /> : job.terminal ? <FileSignature aria-hidden size={16} /> : <Clock aria-hidden size={16} />}
    kicker={t("lawoss.chevron7_card.signing_request")} name={watched?.status === "signed" ? baseName(watched.output) ?? name : name}>
    <ol className="lw-c7-steps" aria-label={t("lawoss.chevron7_card.progress")}>{STEPS.map((step, index) =>
      <li key={step.id} data-done={index < job.step || (index === job.step && job.tone === "good") || undefined} data-current={index === job.step && job.tone !== "good" || undefined}>
        {t(step.label)}</li>)}</ol>
    <p className="lw-c7-summary"><strong>{job.title}</strong> {job.detail}</p>
    {verification && verification.signatures.length ? <ProofBody proof={verification} summary={false} /> : null}
    <Actions active={active} actions={!job.terminal ? [
      { label: t("lawoss.chevron7_card.refresh"), prompt: t("lawoss.chevron7_card.prompt_status", { name: subject }), primary: true },
      { label: t("lawoss.chevron7_card.cancel"), prompt: t("lawoss.chevron7_card.prompt_cancel", { name: subject }) },
    ] : job.tone === "warn" && job.step === 1 ? [
      { label: t("lawoss.chevron7_card.check"), prompt: t("lawoss.chevron7_card.prompt_status", { name: subject }) },
    ] : job.tone === "warn" ? [
      { label: t("lawoss.chevron7_card.validate"), prompt: t("lawoss.chevron7_card.prompt_validate", { name: subject }) },
    ] : []} />
  </Shell>;
}
