/** @jsxImportSource react */
import { useState } from "react";
import { Check, CircleDashed, FileSignature, Laptop, UserCheck, type LucideIcon } from "lucide-react";
import type { ModelRef } from "@/app/types";
import { openDesktopUrl } from "@/app/lib/desktop";
import { t } from "@/i18n";
import { formatUiDate } from "@/lawoss/i18n/format-date";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useProviderListQuery } from "@/react-app/infra/provider-list-query";
import { useWorkspace } from "@/react-app/shell/workspace-provider";
import { offeredProviderItems } from "@/lawoss/shell/model-readiness";
import { MODEL_REGIMES, setModelRegime, useModelRegime, type ModelRegime, type RegimeProvider } from "./model-regime";
import "./model-regime.css";

export const SAK_AI_RESOLUTION_URL = "https://www.sak.sk/wp-content/uploads/2026/06/Uznesenie_12-4-2025_plne-znenie-k-25-11-2025-ff2a4b92.pdf";

const ICON: Record<ModelRegime, LucideIcon> = { own_device: Laptop, processor: FileSignature, client_consent: UserCheck };
const NAME: Record<ModelRegime, () => string> = {
  own_device: () => t("lawoss.model_regime.own_device"),
  processor: () => t("lawoss.model_regime.processor"),
  client_consent: () => t("lawoss.model_regime.client_consent"),
};
const WHEN: Record<ModelRegime, () => string> = {
  own_device: () => t("lawoss.model_regime.own_device_when"),
  processor: () => t("lawoss.model_regime.processor_when"),
  client_consent: () => t("lawoss.model_regime.client_consent_when"),
};

/** Štítok vedľa výberu modelu (návrh č. 101). Číta ten istý zoznam poskytovateľov ako výber modelu, nič navyše nepýta. */
export function ModelRegimeBadge({ model }: { model: ModelRef | null }) {
  const { client, opencodeBaseUrl, selectedWorkspaceRoot } = useWorkspace();
  const { data } = useProviderListQuery({ client, baseUrl: opencodeBaseUrl, directory: selectedWorkspaceRoot, enabled: Boolean(client) });
  const provider = model ? offeredProviderItems(data).find((item) => item.id === model.providerID) : undefined;
  return provider ? <ModelRegimeBadgeView provider={provider} name={provider.name} /> : null;
}

export function ModelRegimeBadgeView({ provider, name }: { provider: RegimeProvider; name: string }) {
  const note = useModelRegime(provider);
  const [open, setOpen] = useState(false);
  const Icon = note ? ICON[note.regime] : CircleDashed;
  const label = note ? NAME[note.regime]() : t("lawoss.model_regime.unset");
  const choose = (regime: ModelRegime | null) => { setModelRegime(provider, regime); setOpen(false); };
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger type="button" className="lw-composer-control lw-regime" data-regime={note?.regime ?? "unset"} title={label} aria-label={t("lawoss.model_regime.badge", { regime: label })}>
      <Icon aria-hidden size={14} /><span>{label}</span>
    </PopoverTrigger>
    <PopoverContent side="top" align="start" className="lw-regime-panel">
      <ModelRegimeChoice provider={provider} name={name} onChoose={choose} />
    </PopoverContent>
  </Popover>;
}

export function ModelRegimeChoice({ provider, name, onChoose }: { provider: RegimeProvider; name: string; onChoose: (regime: ModelRegime | null) => void }) {
  const note = useModelRegime(provider);
  return <>
    <header><b>{t("lawoss.model_regime.title")}</b><small>{name}</small></header>
    <ul>{MODEL_REGIMES.map((regime) => {
      const Icon = ICON[regime], active = note?.regime === regime;
      return <li key={regime}><button type="button" aria-pressed={active} onClick={() => onChoose(regime)}>
        <Icon aria-hidden size={16} /><span><b>{NAME[regime]()}</b><small>{WHEN[regime]()}</small></span>{active && <Check aria-hidden size={16} />}
      </button></li>;
    })}</ul>
    {provider.localEndpoint && <p data-local>{t("lawoss.model_regime.local_note")}</p>}
    <p>{t("lawoss.model_regime.note")} {t("lawoss.model_regime.cz_note")}</p>
    <footer>
      <button type="button" onClick={() => void openDesktopUrl(SAK_AI_RESOLUTION_URL)}>{t("lawoss.model_regime.source")}</button>
      {note && <><span>{t("lawoss.model_regime.set_on", { date: formatUiDate(note.setAt) })}</span>
        <button type="button" onClick={() => onChoose(null)}>{t("lawoss.model_regime.clear")}</button></>}
    </footer>
  </>;
}
