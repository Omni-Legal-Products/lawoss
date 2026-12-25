/** @jsxImportSource react */
/**
 * LAWOSS: the assistant part of the Chevron7 card (spec 89). One switch registers the Chevron7
 * MCP and its LAWOSS skill through the native connector API; "Only verification" swaps it for
 * the read-only server. State comes from the connector list, never from local storage.
 */
import { type ReactNode, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, FolderLock, ShieldCheck } from "lucide-react";

import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/sonner";
import { t, type Language } from "@/i18n";
import { chevron7AssistantMode, isChevron7Helper, setChevron7Assistant, type Chevron7AssistantMode } from "./chevron7-assistant";

type Props = { client: LegalworkServerClient; workspaceId: string; helper?: string; locale: Language };

export function Chevron7AssistantSection({ client, workspaceId, helper, locale }: Props) {
  const cache = useQueryClient();
  const key = ["lawoss", "chevron7", "assistant", workspaceId] as const;
  const query = useQuery({ queryKey: key, queryFn: async () => chevron7AssistantMode((await client.listMcp(workspaceId)).items.map(item => item.name)), staleTime: 10_000 });
  const [busy, setBusy] = useState(false);
  const change = async (mode: Chevron7AssistantMode) => {
    if (busy) return;
    setBusy(true);
    try {
      await setChevron7Assistant(client, workspaceId, helper, mode);
      toast.success(t(mode === "off" ? "lawoss.integrations.chevron7.assistant_off" : "lawoss.integrations.chevron7.assistant_on", locale));
    } catch {
      toast.error(t("lawoss.integrations.chevron7.assistant_failed", locale));
    } finally {
      await cache.invalidateQueries({ queryKey: key });
      setBusy(false);
    }
  };
  return <Chevron7AssistantRows locale={locale} mode={query.data} busy={busy || query.isPending} canEnable={isChevron7Helper(helper)} onChange={mode => void change(mode)} />;
}

/** Ungated rows, exported for tests. */
export function Chevron7AssistantRows({ locale, mode, busy, canEnable, onChange }: {
  locale: Language; mode?: Chevron7AssistantMode; busy: boolean; canEnable: boolean; onChange: (mode: Chevron7AssistantMode) => void;
}) {
  const on = mode === "full" || mode === "read-only";
  return (
    <section data-lawoss-chevron7-assistant={mode ?? "unknown"} aria-label={t("lawoss.integrations.chevron7.assistant", locale)}
      className="mt-4 overflow-hidden rounded-[var(--lw-radius-xl)] border border-[rgba(201,162,74,0.32)] bg-[linear-gradient(110deg,rgba(201,162,74,0.10),transparent_65%)]">
      <Row icon={<Bot aria-hidden className="size-4" />} title={t("lawoss.integrations.chevron7.assistant", locale)}
        detail={t("lawoss.integrations.chevron7.assistant_detail", locale)}>
        <Switch checked={on} disabled={busy || (!on && !canEnable)} aria-label={t("lawoss.integrations.chevron7.assistant", locale)}
          onCheckedChange={checked => onChange(checked ? "full" : "off")} />
      </Row>
      <Row icon={<ShieldCheck aria-hidden className="size-4" />} title={t("lawoss.integrations.chevron7.read_only", locale)}
        detail={t("lawoss.integrations.chevron7.read_only_detail", locale)}>
        <Switch size="sm" checked={mode === "read-only"} disabled={busy || !on} aria-label={t("lawoss.integrations.chevron7.read_only", locale)}
          onCheckedChange={checked => onChange(checked ? "read-only" : "full")} />
      </Row>
      <p className="flex items-start gap-2 border-t border-dls-border px-4 py-2.5 text-xs leading-relaxed text-dls-secondary">
        <FolderLock aria-hidden className="mt-0.5 size-3.5 shrink-0 text-[var(--lw-gold)]" />
        {t(on || canEnable ? "lawoss.integrations.chevron7.assistant_privacy" : "lawoss.integrations.chevron7.assistant_unavailable", locale)}
      </p>
    </section>
  );
}

function Row({ icon, title, detail, children }: { icon: ReactNode; title: string; detail: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3 [&+&]:border-t [&+&]:border-dls-border">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[rgba(201,162,74,0.14)] text-[var(--lw-gold)]">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-dls-text">{title}</p>
        <p className="text-xs text-dls-secondary">{detail}</p>
      </div>
      {children}
    </div>
  );
}
