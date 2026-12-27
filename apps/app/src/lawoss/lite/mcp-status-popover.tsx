/** @jsxImportSource react */
/**
 * LAWOSS: „7 MCP pripojené“ v stavovom riadku. Po prejdení myšou alebo kliknutí ukáže, ktoré nástroje to sú a či
 * fungujú; nahrádza riadok „Registre pripravené“ v bočnom paneli (jeden stav na jednom mieste, MČ 27. 12. 2026).
 * Číta mapu z `mcp-status-store`, žiadne ďalšie čítanie MCP.
 */
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import type { McpStatusMap } from "@/app/types";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { chevron7AssistantMode } from "../domains/integrations/chevron7-assistant";
import { CHEVRON7_NAME } from "../domains/integrations/chevron7-card";
import { connectorName } from "../domains/marketplace/mcp-servers";
import { useMcpStatuses } from "./mcp-status-store";
import { settingsPath } from "./sidebar-footer";

export type McpRow = { id: string; name: string; state: "ready" | "starting" | "login" | "failing" };

const STATE: Readonly<Record<string, McpRow["state"]>> = {
  connected: "ready", pending: "starting", needs_auth: "login", needs_client_registration: "login",
};

/** Zapnuté nástroje, tie s problémom prvé; vypnuté sa neukazujú. */
export function mcpRows(statuses: McpStatusMap | null, locale: Language): McpRow[] {
  return Object.entries(statuses ?? {})
    .filter(([, entry]) => entry.status !== "disabled")
    .map(([id, entry]): McpRow => ({
      id,
      name: chevron7AssistantMode([id]) === "off" ? connectorName(id, locale) ?? id : CHEVRON7_NAME,
      state: STATE[entry.status] ?? "failing",
    }))
    .sort((left, right) => Number(left.state === "ready") - Number(right.state === "ready") || left.name.localeCompare(right.name, locale));
}

/** Koľko zapnutých nástrojov nefunguje alebo čaká na prihlásenie; spúšťanie nie je chyba. */
export const mcpProblemCount = (rows: readonly McpRow[]): number =>
  rows.filter((row) => row.state === "failing" || row.state === "login").length;

const STATE_LABEL = {
  starting: "lawoss.lite.tools_state_starting",
  login: "lawoss.lite.tools_state_login",
  failing: "lawoss.lite.tools_state_failing",
} as const;

export function McpStatusList({ rows, locale }: { rows: readonly McpRow[]; locale: Language }) {
  return (
    <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
      {rows.map((row) => (
        <li key={row.id} className="flex items-center gap-2.5 py-1 text-[13px]" data-lawoss-tool={row.id} data-state={row.state}>
          <span aria-hidden className="lw-registers-dot" data-state={row.state === "ready" ? "ready" : row.state === "starting" ? "starting" : "failing"} />
          <span className="min-w-0 flex-1 truncate">{row.name}</span>
          {row.state === "ready" ? null : <span className="shrink-0 text-xs text-muted-foreground">{t(STATE_LABEL[row.state], locale)}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Text stavu s počtom; bez známych nástrojov len pôvodný text bez okienka. */
export function McpStatusPopover({ workspaceId, label }: { workspaceId?: string | null; label: string }) {
  const locale = useLocale();
  const rows = mcpRows(useMcpStatuses(), locale);
  if (!rows.length) return <span className="truncate text-muted-foreground text-xs">{label}</span>;
  return <McpStatusPopoverView workspaceId={workspaceId} label={label} rows={rows} locale={locale} />;
}

export function McpStatusPopoverView({ workspaceId, label, rows, locale }: { workspaceId?: string | null; label: string; rows: readonly McpRow[]; locale: Language }) {
  const { state } = useLocation();
  const [open, setOpen] = useState(false);
  const problems = mcpProblemCount(rows);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        openOnHover
        delay={150}
        className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        data-lawoss-tools-status=""
      >
        <span className="truncate">{label}</span>
        {problems ? <span className="shrink-0 font-medium text-[var(--lw-warning)]">· {t("lawoss.lite.tools_problems", locale, { count: problems })}</span> : null}
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="gap-2.5">
        <PopoverTitle className="text-xs font-medium text-muted-foreground">{t("lawoss.lite.tools_title", locale)}</PopoverTitle>
        <McpStatusList rows={rows} locale={locale} />
        <Link to={settingsPath(workspaceId, "extensions/mcp")} state={state} onClick={() => setOpen(false)}
          className="flex items-center gap-1.5 border-t border-border pt-2.5 text-xs font-medium text-foreground hover:underline" data-lawoss-tools-open="">
          {t("lawoss.lite.tools_open", locale)}<ArrowRight aria-hidden className="size-3.5" />
        </Link>
      </PopoverContent>
    </Popover>
  );
}
