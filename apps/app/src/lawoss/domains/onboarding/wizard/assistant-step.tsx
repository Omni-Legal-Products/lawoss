/** @jsxImportSource react */
/**
 * Krok 4 „Váš AI asistent“ (C1): karty pripojených poskytovateľov so stavom, diagram toku podkladov, stav AI
 * hraníc pri akcii a „Pokračovať bez AI“. Pri pripojenom poskytovateľovi je model vybraný sám a dá sa zmeniť
 * v malom výbere (N-A2-5). Pripojenie ostáva v natívnych Nastaveniach AI (Native UI first);
 * dlhé vysvetlenie o ochrane údajov (`AiGuidance`) je v rozbaľovacích Podrobnostiach.
 */
import type { ReactNode } from "react";
import { Bot, CircleAlert, CircleCheck, CircleMinus, Cloud, FileText, Loader2, Plug, ShieldCheck, ShieldOff } from "lucide-react";
import type { Language } from "@/i18n";
import type { ModelRef } from "@/app/types";
import { AiGuidance } from "../../ai/guidance";
import { useAiBoundaries } from "../../ai/boundaries-store";
import { useOnboardingModel, useOnboardingModelSelect, type AiModelView } from "../ai-step";
import { FlowDiagram, type FlowNode } from "./illustrations";
import { StatusBadge, StepScreen, type StatusTone } from "./wizard-frame";
import type { WizardText, WizardTextKey } from "./wizard-text";

const STATE_TEXT: Record<AiModelView["state"], WizardTextKey> = {
  checking: "aiStateChecking",
  ready: "aiStateReady",
  "no-model": "aiStateNone",
  "pick-model": "aiStatePick",
  unavailable: "aiStateUnavailable",
  "no-workspace": "aiStateNoWorkspace",
  unreachable: "aiStateUnreachable",
};

export const modelTone = (state: AiModelView["state"]): StatusTone =>
  state === "ready" ? "ok" : state === "checking" ? "checking" : state === "no-model" || state === "no-workspace" ? "off" : "warn";

/**
 * Karta „Zatiaľ žiadny poskytovateľ“: pri neoverenom pripojení „Pozor“ (N-A5-8), inak „Nepripojené“.
 * Bez poskytovateľa je to stav, nie chyba, preto nie červené „Chýba“ (živý test 30. 11.).
 */
const providerTone = (state: AiModelView["state"]): StatusTone => state === "checking" ? "checking" : state === "unreachable" ? "warn" : "off";

/** Stavy, v ktorých má výber modelu zmysel: pripojený poskytovateľ s modelom alebo bez neho. */
const PICKABLE: ReadonlySet<AiModelView["state"]> = new Set(["ready", "pick-model", "unavailable"]);

/** Malý výber modelu pripojených poskytovateľov (N-A2-5); hodnota je poradie v zozname. */
function ModelPicker({ text, model, busy, onSelect }: { text: WizardText; model: AiModelView; busy: boolean; onSelect: (model: ModelRef) => void }) {
  const choices = model.choices ?? [];
  const current = choices.findIndex((choice) => choice.providerID === model.selected?.providerID && choice.modelID === model.selected?.modelID);
  return (
    <label className="grid gap-1.5" data-lawoss-ai-model-picker>
      <span className="lw-wiz-label">{text("aiModelPick")}</span>
      <select
        className="lw-onb-select"
        aria-label={text("aiModelPick")}
        value={current >= 0 ? String(current) : ""}
        disabled={busy}
        onChange={(event) => { const choice = choices[Number(event.target.value)]; if (choice) onSelect({ providerID: choice.providerID, modelID: choice.modelID }); }}
      >
        {current >= 0 ? null : <option value="" disabled>{text("aiModelChoose")}</option>}
        {choices.map((choice, index) => <option key={`${choice.providerID}/${choice.modelID}`} value={String(index)}>{choice.label}</option>)}
      </select>
    </label>
  );
}

const toneIcon = (tone: StatusTone): ReactNode =>
  tone === "ok" ? <CircleCheck className="size-3.5" /> : tone === "checking" ? <Loader2 className="size-3.5 animate-spin" /> : tone === "off" ? <CircleMinus className="size-3.5" /> : <CircleAlert className="size-3.5" />;

export function AssistantStepView({ text, locale, model, boundariesOn, busy, nav, onOpenAiSettings, onContinue, onSelectModel, agentMode }: {
  text: WizardText;
  locale: Language;
  model: AiModelView;
  /** Stav AI hraníc zo servera; `null` = zatiaľ neznámy (veta sa neukáže). */
  boundariesOn: boolean | null;
  busy: boolean;
  nav?: ReactNode;
  onOpenAiSettings: () => void;
  onContinue: () => void;
  /** Zmena modelu; bez nej sa výber neukáže. */
  onSelectModel?: (model: ModelRef) => void;
  /** Voľba „Ako agent pracuje“ (`AgentModeSection`), viditeľná pred hlavným tlačidlom. */
  agentMode?: ReactNode;
}) {
  const ready = model.state === "ready";
  const checking = model.state === "checking";
  const providers = model.providers ?? [];
  const tone = modelTone(model.state);
  const nodes: FlowNode[] = [
    { key: "docs", icon: <FileText className="size-5" />, label: text("aiFlowDocs") },
    { key: "assistant", icon: <Bot className="size-5" />, label: text("aiFlowAssistant") },
    { key: "provider", icon: <Cloud className="size-5" />, label: providers[0]?.name ?? text("aiFlowProvider"), emphasis: true },
  ];
  return (
    <StepScreen
      step="ai" title={text("aiTitle")} lead={<p>{text("aiLead")}</p>} nav={nav}
      details={<AiGuidance locale={locale} />} detailsLabel={text("aiDetails")}
    >
      <figure className="lw-wiz-figure">
        <FlowDiagram label={text("aiFlowCaption")} nodes={nodes} />
        <figcaption>{text("aiFlowCaption")}</figcaption>
      </figure>
      <section className="grid gap-2" aria-label={text("aiProviders")}>
        <h3 className="lw-wiz-label">{text("aiProviders")}</h3>
        <ul className="lw-wiz-providers">
          {providers.length ? providers.map((provider, index) => (
            <li key={provider.id} className="lw-wiz-provider" data-connected="true">
              <Plug className="size-5" aria-hidden />
              <span className="min-w-0 flex-1">
                <strong>{provider.name}</strong>
                {index === 0 ? <small>{ready && model.modelLabel ? text("aiModel", { model: model.modelLabel }) : text("aiNoModel")}</small> : null}
              </span>
              <StatusBadge text={text} tone="ok" icon={<CircleCheck className="size-3.5" />} />
            </li>
          )) : (
            <li className="lw-wiz-provider" data-connected="false">
              <Plug className="size-5" aria-hidden />
              {/* N-A5-8: pri neoverenom pripojení stav poskytovateľa nepoznáme, „Nepripojené“ by bolo nepravdivé; inak to povie odznak. */}
              <span className="min-w-0 flex-1"><strong>{text(checking ? "aiProviderChecking" : "aiNoProvider")}</strong>{model.state === "unreachable" ? <small>{text("aiStateUnreachable")}</small> : null}</span>
              <StatusBadge text={text} tone={providerTone(model.state)} icon={toneIcon(providerTone(model.state))} />
            </li>
          )}
        </ul>
      </section>
      {onSelectModel && PICKABLE.has(model.state) && model.choices?.length ? (
        <ModelPicker text={text} model={model} busy={busy} onSelect={onSelectModel} />
      ) : null}
      <p role="status" className="lw-wiz-state" data-lawoss-ai-model={model.state} data-tone={tone}>
        <span aria-hidden="true">{toneIcon(tone)}</span>
        <span className="min-w-0 flex-1">{text(model.onlyFree ? "aiFreeOnly" : model.slow ? "aiStateCheckingSlow" : STATE_TEXT[model.state])}</span>
      </p>
      {/* Prvý štart enginu trvá aj desiatky sekúnd; overenie preto nikdy neblokuje ďalší krok. */}
      {checking ? <p className="lw-wiz-hint">{text("aiCheckingHint")}</p> : null}
      {boundariesOn === null ? null : (
        <p className="lw-wiz-note" data-lawoss-ai-boundaries={boundariesOn ? "on" : "off"}>
          {boundariesOn ? <ShieldCheck className="size-4 shrink-0" aria-hidden /> : <ShieldOff className="size-4 shrink-0" aria-hidden />}
          <span className="min-w-0 flex-1">{text(boundariesOn ? "aiBoundariesOn" : "aiBoundariesOff")}</span>
        </p>
      )}
      {agentMode}
      <div className="lw-wiz-actions">
        {ready ? (
          <>
            <button type="button" className="lw-btn gold" disabled={busy} onClick={onContinue}>{text("continue")}</button>
            <button type="button" className="lw-btn" disabled={busy} onClick={onOpenAiSettings}>{text("aiManage")}</button>
          </>
        ) : (
          <>
            {/* N-A5-8: poskytovateľ neodpovedal; prvé je znova overiť, nie pripájať. */}
            {model.retry ? <button type="button" className="lw-btn gold" disabled={busy} onClick={model.retry} data-lawoss-ai-retry>{text("aiRetry")}</button> : null}
            {model.state === "no-workspace" ? null : (
              <button type="button" className={model.retry ? "lw-btn" : "lw-btn gold"} disabled={busy} onClick={onOpenAiSettings}>{text("aiConnect")}</button>
            )}
            <button type="button" className={model.state === "no-workspace" ? "lw-btn gold" : "lw-btn"} disabled={busy} onClick={onContinue}>{text(checking ? "continue" : "aiWithout")}</button>
          </>
        )}
      </div>
    </StepScreen>
  );
}

/** Krok s živým stavom modelu a AI hraníc. */
export function AssistantStep(props: Omit<Parameters<typeof AssistantStepView>[0], "model" | "boundariesOn" | "onSelectModel">) {
  const model = useOnboardingModel();
  const select = useOnboardingModelSelect();
  const boundaries = useAiBoundaries();
  return <AssistantStepView {...props} model={model} boundariesOn={boundaries ? boundaries.enforced : null} onSelectModel={select} />;
}
