/** @jsxImportSource react */
/**
 * Časť „Ako agent pracuje“ kroku AI asistent (do 22. 12. 2026 samostatný krok 5): voľba režimu je vždy viditeľná,
 * diagram Prečíta → Navrhne zmenu → Vy schválite → Vykoná a ukážka karty sú v Podrobnostiach. Predvolené je schvaľovanie; YOLO je samostatná karta s existujúcim potvrdením
 * (texty `lawoss.yolo.confirm_*`) a rešpektuje zámok firmy. Zapisuje sa cez existujúce API (agent-mode.ts).
 */
import { useEffect, useId, useRef, useState } from "react";
import { BookOpen, Check, CircleAlert, FilePen, Hand, ShieldCheck, TriangleAlert, UserCheck } from "lucide-react";
import { t, type Language } from "@/i18n";
import { FlowDiagram } from "./illustrations";
import type { WizardText } from "./wizard-text";
import type { AgentState, FirmControl } from "./agent-mode";

/** Statická ukážka karty schválenia (nie skutočná karta, tlačidlá nič nerobia). */
export function ApprovalCardPreview({ text }: { text: WizardText }) {
  return (
    <figure className="lw-wiz-approval" aria-label={text("previewLabel")}>
      <div className="lw-wiz-approval-card" aria-hidden="true">
        <p className="lw-wiz-approval-title"><FilePen className="size-4" /> {text("previewTitle")}</p>
        <p className="lw-wiz-approval-change">
          <span className="lw-wiz-approval-from">{text("previewFrom")}</span>
          <span className="lw-wiz-approval-arrow">→</span>
          <span>{text("previewTo")}</span>
        </p>
        <p className="lw-wiz-approval-buttons">
          <span className="lw-wiz-fake-btn primary">{text("previewAllow")}</span>
          <span className="lw-wiz-fake-btn">{text("previewDeny")}</span>
        </p>
      </div>
      <figcaption>{text("previewLabel")}. {text("previewCaption")}</figcaption>
    </figure>
  );
}

export type AgentModeSectionProps = {
  text: WizardText;
  locale: Language;
  state: AgentState;
  canWrite: boolean;
  saving: boolean;
  failed: boolean;
  /** Kto smie meniť pravidlá zmien: advokát, advokát po uvoľnení firemného pravidla, alebo nikto (zámok firmy). */
  control: FirmControl;
  busy: boolean;
  /** Advokát prišiel zmeniť režim zo súhrnu: časť sa posunie do okna. */
  reveal?: boolean;
  onYolo: (enabled: boolean) => void;
  onAsk: () => void;
};

export function AgentModeSection({ text, locale, state, canWrite, saving, failed, control, busy, reveal = false, onYolo, onAsk }: AgentModeSectionProps) {
  const [confirming, setConfirming] = useState(false);
  const group = useId(), confirmTitle = useId();
  const confirmButton = useRef<HTMLButtonElement | null>(null);
  const section = useRef<HTMLElement | null>(null);
  useEffect(() => { if (reveal) section.current?.scrollIntoView?.({ block: "center" }); }, [reveal]);
  const yolo = state.yolo;
  const yoloOn = Boolean(yolo?.enabled);
  const locked = Boolean(yolo?.locked);
  const yoloDisabled = busy || saving || !yolo || locked || !canWrite;
  // Pri zmenách bez pýtania nie je vybraná ani jedna karta: obrazovka nesmie tvrdiť „pýta sa“ a zároveň varovať.
  const allow = !yoloOn && state.edits === "allow";
  const canAsk = allow && control !== "locked" && canWrite;
  const selected = yoloOn || confirming ? "yolo" : allow ? null : "ask";
  const yoloNote = locked ? text("modeLocked") : yolo && !canWrite ? text("modeHostOnly") : !yolo && !state.loading ? text("modeUnavailable") : null;
  const lead = yoloOn ? text("approvalsLeadYolo") : allow ? text("approvalsLeadAllow") : text("approvalsLead");
  // Potvrdenie YOLO dostane fokus hneď po otvorení (na bezpečné Zrušiť, nie na zapnutie); Escape ho zruší.
  useEffect(() => { if (confirming) confirmButton.current?.focus(); }, [confirming]);
  return (
    <section ref={section} className="grid gap-2" aria-label={text("approvalsTitle")} data-lawoss-agent-mode={selected ?? "allow"}>
      <h3 className="lw-wiz-label">{text("approvalsTitle")}</h3>
      <p className="text-sm text-muted-foreground">{lead}</p>
      <fieldset className="lw-wiz-field" aria-busy={state.loading || saving}>
        <legend className="sr-only">{text("modeLabel")}</legend>
        <div className="lw-wiz-cards">
          <label className="lw-wiz-card-option" data-selected={selected === "ask" ? "true" : undefined}>
            <input type="radio" name={`${group}-mode`} checked={selected === "ask"} disabled={busy || saving || (yoloOn && yoloDisabled) || (allow && !canAsk)}
              onChange={() => { setConfirming(false); if (yoloOn) onYolo(false); else if (allow) onAsk(); }} />
            <span>
              <strong><ShieldCheck className="size-4" aria-hidden /> {text("modeAsk")} <span className="lw-wiz-tag">{text("recommended")}</span>{allow ? <span className="lw-wiz-tag" data-tone="warn">{text("modeAllowNow")}</span> : null}</strong>
              <small>{text("modeAskHint")}</small>
            </span>
          </label>
          <label className="lw-wiz-card-option lw-wiz-card-yolo" data-selected={selected === "yolo" ? "true" : undefined}>
            <input type="radio" name={`${group}-mode`} checked={selected === "yolo"} disabled={yoloDisabled}
              onChange={() => { if (!yoloOn) setConfirming(true); }} />
            <span>
              <strong><Hand className="size-4" aria-hidden /> {text("modeYolo")}</strong>
              <small>{text("modeYoloHint")}</small>
              {yoloOn ? <small className="lw-wiz-warn-text"><TriangleAlert className="size-3.5" aria-hidden /> {text("modeYoloOn")}</small> : null}
              {yoloNote ? <small>{yoloNote}</small> : null}
            </span>
          </label>
        </div>
      </fieldset>
      {confirming && !yoloOn ? (
        <div role="alertdialog" aria-labelledby={confirmTitle} className="lw-wiz-confirm" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setConfirming(false); } }}>
          <p id={confirmTitle} className="font-medium">{t("lawoss.yolo.confirm_title", locale)}</p>
          <p>{t("lawoss.yolo.confirm_body", locale)}</p>
          <p>{t("lawoss.yolo.confirm_clients", locale)}</p>
          <p className="font-medium">{t("lawoss.yolo.confirm_undo", locale)}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="lw-btn lw-btn-danger" disabled={saving} onClick={() => { setConfirming(false); onYolo(true); }}>{t("lawoss.yolo.confirm_on", locale)}</button>
            <button ref={confirmButton} type="button" className="lw-btn" disabled={saving} onClick={() => setConfirming(false)}>{t("lawoss.yolo.confirm_cancel", locale)}</button>
          </div>
        </div>
      ) : null}
      {allow ? (
        <div className="lw-wiz-note" data-tone="warn">
          <CircleAlert className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{text(control === "own" ? "permAllow" : "permFirm")}</span>
          {canAsk ? <button type="button" className="lw-btn" disabled={busy || saving || confirming} onClick={onAsk}>{text("permAsk")}</button> : null}
        </div>
      ) : null}
      {saving ? <p role="status" className="text-sm text-muted-foreground">{text("modeSaving")}</p> : null}
      {failed ? <p role="alert" className="lw-status err">{text("modeFailed")}</p> : null}
      <details className="lw-wiz-details">
        <summary>{text("details")}</summary>
        <div className="lw-wiz-details-body grid gap-3">
          <FlowDiagram label={text("flowLabel")} nodes={[
            { key: "read", icon: <BookOpen className="size-5" />, label: text("flowRead") },
            { key: "propose", icon: <FilePen className="size-5" />, label: text("flowPropose") },
            { key: "approve", icon: <UserCheck className="size-5" />, label: text("flowApprove"), emphasis: true },
            { key: "do", icon: <Check className="size-5" />, label: text("flowDo") },
          ]} />
          <ApprovalCardPreview text={text} />
          <p>{text("approvalsDetails")}</p>
        </div>
      </details>
    </section>
  );
}
