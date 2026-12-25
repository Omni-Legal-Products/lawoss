/** @jsxImportSource react */
/**
 * LAWOSS: „Nástroje kancelárie“ ako prehľad dlaždíc s ikonou a stavom (MČ 15. 12. 2026: Chevron7, datové
 * schránky a podobné majú byť hore, s ikonami a prehľadne, nie ako stena textu). Dlaždica vedie jedným ťuknutím
 * na hlavnú akciu; nastavenie nástroja ostáva v jeho doterajšej karte (`?library=office&tool=<id>`).
 */
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ChevronRight, Inbox, Landmark, MessageSquareQuote, Settings2, type LucideIcon } from "lucide-react";

import { openDesktopUrl } from "@/app/lib/desktop";
import { isDesktopRuntime, isMacPlatform, isWindowsPlatform } from "@/app/utils";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { resolveBrandIconSrc } from "@/react-app/design-system/extension-icon-src";

import chevron7Icon from "../../../../../../lawoss/brand/chevron7-icon.png";
import autogramIcon from "../../../../../../lawoss/brand/autogram-icon.png";
import { COMMENTARY_PATH, DATA_BOX_MAIL_PATH } from "../../lite/links";
import { AUTOGRAM_WINDOWS_INSTALL_URL, autogramSigningStatusQuery } from "./autogram-file-action";
import { CHEVRON7_INSTALL_URL, CHEVRON7_NAME, shouldCheckChevron7Installed } from "./chevron7-card";
import { chevron7StatusQuery } from "./chevron7-file-action";
import { dataBoxApi, type DataBoxRequest } from "./datove-schranky";
import { mailboxApi, type MailboxRequest } from "./slovensko-sk";
import { useOfficeJurisdiction } from "../marketplace/bundles-panel";

export type OfficeToolId = "chevron7" | "autogram" | "datove-schranky" | "slovensko-sk" | "komentare" | "google";
type Tone = "ok" | "todo" | "muted";
type Action = { kind: "detail"; tool: OfficeToolId } | { kind: "route"; path: string } | { kind: "url"; url: string } | { kind: "library"; library: "google" } | null;

export type OfficeTile = {
  id: OfficeToolId;
  name: string;
  subtitle: string;
  /** Obrázková ikona (Chevron7, Autogram) alebo ikona v gradiente. */
  image?: string;
  icon?: LucideIcon | "google";
  gradient?: string;
  tone: Tone;
  status: string;
  cta: string | null;
  action: Action;
  /** Druhá akcia (nastavenia), keď hlavná vedie inam. */
  settings?: OfficeToolId;
};

type Requests = { dataBoxRequest: DataBoxRequest | null; slovenskoSkRequest: MailboxRequest | null };

/** Stav nástrojov kancelárie z ich vlastných rozhraní; nič sa nespúšťa ani neinštaluje. */
export function useOfficeTiles({ dataBoxRequest, slovenskoSkRequest }: Requests): OfficeTile[] {
  const locale = useLocale();
  const jurisdiction = useOfficeJurisdiction(undefined);
  const desktop = isDesktopRuntime();
  const mac = isMacPlatform();
  const windows = desktop && isWindowsPlatform();
  const chevron7 = useQuery({ ...chevron7StatusQuery, enabled: shouldCheckChevron7Installed({ desktopRuntime: desktop, isMac: mac }) });
  const autogram = useQuery({ ...autogramSigningStatusQuery, enabled: windows });
  const dataBoxes = useQuery({
    queryKey: ["lawoss", "office-tools", "data-boxes"],
    queryFn: () => dataBoxApi(dataBoxRequest!).list(),
    enabled: Boolean(dataBoxRequest), retry: false, staleTime: 30_000,
  });
  const mailboxes = useQuery({
    queryKey: ["lawoss", "office-tools", "slovensko-sk"],
    queryFn: async () => (await mailboxApi(slovenskoSkRequest!).load()).mailboxes,
    enabled: Boolean(slovenskoSkRequest), retry: false, staleTime: 30_000,
  });
  const s = (key: string, values?: Record<string, string | number>) => t(key, locale, values);
  const tiles: OfficeTile[] = [];
  if (mac) {
    const installed = chevron7.data?.installed;
    tiles.push({
      id: "chevron7", name: CHEVRON7_NAME, subtitle: s("lawoss.office.chevron7_sub"), image: chevron7Icon,
      tone: installed ? "ok" : installed === false ? "todo" : "muted",
      status: chevron7.isPending && desktop ? s("lawoss.office.status_checking") : installed ? [s("lawoss.office.status_installed"), chevron7.data?.version].filter(Boolean).join(" · ")
        : installed === false ? s("lawoss.office.status_missing") : s("lawoss.office.status_unknown"),
      cta: installed === false ? s("lawoss.office.cta_install") : s("lawoss.office.cta_open"),
      action: installed === false ? { kind: "url", url: CHEVRON7_INSTALL_URL } : { kind: "detail", tool: "chevron7" },
    });
  }
  if (windows) {
    const status = autogram.data;
    const installed = status ? status.installed || status.running : undefined;
    tiles.push({
      id: "autogram", name: "Autogram", subtitle: s("lawoss.office.autogram_sub"), image: autogramIcon,
      tone: installed ? "ok" : installed === false ? "todo" : "muted",
      status: autogram.isPending ? s("lawoss.office.status_checking") : installed ? s("lawoss.office.status_installed")
        : installed === false ? s("lawoss.office.status_missing") : s("lawoss.office.status_unknown"),
      cta: installed === false ? s("lawoss.office.cta_install") : null,
      action: installed === false ? { kind: "url", url: AUTOGRAM_WINDOWS_INSTALL_URL } : null,
    });
  }
  const boxes = dataBoxes.data?.length ?? 0;
  tiles.push({
    id: "datove-schranky", name: s("lawoss.office.datovky_name"), subtitle: s("lawoss.office.datovky_sub"), icon: Inbox, gradient: "from-[#3b82f6] to-[#ef4444]",
    tone: boxes ? "ok" : dataBoxRequest ? "todo" : "muted",
    status: !dataBoxRequest ? s("lawoss.office.status_host_only") : dataBoxes.isPending ? s("lawoss.office.status_checking")
      : boxes ? s("lawoss.office.status_connected", { count: boxes }) : s("lawoss.office.status_disconnected"),
    cta: !dataBoxRequest ? null : boxes ? s("lawoss.office.cta_open") : s("lawoss.office.cta_connect"),
    action: !dataBoxRequest ? null : boxes ? { kind: "route", path: DATA_BOX_MAIL_PATH } : { kind: "detail", tool: "datove-schranky" },
    ...(boxes ? { settings: "datove-schranky" as const } : {}),
  });
  const accounts = mailboxes.data?.length ?? 0;
  tiles.push({
    id: "slovensko-sk", name: "slovensko.sk", subtitle: s("lawoss.office.slovensko_sub"), icon: Landmark, gradient: "from-[#2563eb] to-[#0ea5e9]",
    tone: accounts ? "ok" : slovenskoSkRequest ? "todo" : "muted",
    status: !slovenskoSkRequest ? s("lawoss.office.status_host_only") : mailboxes.isPending ? s("lawoss.office.status_checking")
      : accounts ? s("lawoss.office.status_connected", { count: accounts }) : s("lawoss.office.status_disconnected"),
    cta: !slovenskoSkRequest ? null : accounts ? s("lawoss.office.cta_manage") : s("lawoss.office.cta_connect"),
    action: slovenskoSkRequest ? { kind: "detail", tool: "slovensko-sk" } : null,
  });
  tiles.push({
    id: "komentare", name: t("lawoss.commentary.nav_title", locale), subtitle: s("lawoss.office.commentary_sub"), icon: MessageSquareQuote,
    gradient: "from-[#a855f7] to-[#c9a24a]", tone: "ok", status: s("lawoss.office.status_ready"), cta: s("lawoss.office.cta_open"),
    action: { kind: "route", path: COMMENTARY_PATH },
  });
  tiles.push({
    id: "google", name: "Google Workspace", subtitle: s("lawoss.office.google_sub"), icon: "google", tone: "muted",
    status: "", cta: s("lawoss.office.cta_open"), action: { kind: "library", library: "google" },
  });
  // Schránka jurisdikcie kancelárie ide pred tú druhú (MČ 15. 12.: pri SK sú datovky ponuka, pri CZ hlavná schránka).
  if (jurisdiction === "cz") return tiles;
  const czech = tiles.findIndex(tile => tile.id === "datove-schranky");
  const slovak = tiles.findIndex(tile => tile.id === "slovensko-sk");
  [tiles[czech], tiles[slovak]] = [tiles[slovak]!, tiles[czech]!];
  return tiles;
}

function useTileNavigation() {
  const navigate = useNavigate();
  const [, setParams] = useSearchParams();
  const library = (library: string, tool?: OfficeToolId) => setParams(previous => {
    const next = new URLSearchParams(previous);
    next.delete("connection");
    next.set("library", library);
    if (tool) next.set("tool", tool); else next.delete("tool");
    return next;
  });
  return (action: Action) => {
    if (!action) return;
    if (action.kind === "route") navigate(action.path);
    else if (action.kind === "url") void openDesktopUrl(action.url);
    else if (action.kind === "library") library(action.library);
    else library("office", action.tool);
  };
}

const DOT: Record<Tone, string> = {
  ok: "bg-green-9 shadow-[0_0_8px_var(--color-green-9,#4ade80)]",
  todo: "bg-[var(--lw-gold)]",
  muted: "bg-dls-secondary/50",
};

function TileIcon({ tile }: { tile: OfficeTile }) {
  if (tile.image) return <img src={tile.image} alt="" className="size-12 rounded-[14px] shadow-[0_10px_24px_-12px_rgba(201,162,74,0.65)]" />;
  if (tile.icon === "google") {
    return <span className="grid size-12 place-items-center rounded-[14px] border border-dls-border bg-background"><img alt="" className="size-7" src={resolveBrandIconSrc(undefined, "google")} /></span>;
  }
  const Icon = tile.icon ?? Inbox;
  return <span className={`grid size-12 place-items-center rounded-[14px] bg-gradient-to-br text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)] ${tile.gradient ?? ""}`}><Icon className="size-6" /></span>;
}

/** Mriežka dlaždíc; v tichom pohybe (motion) a bez neho pri `prefers-reduced-motion`. */
export function OfficeToolsGrid({ tiles, title = true }: { tiles: readonly OfficeTile[]; title?: boolean }) {
  const locale = useLocale();
  const go = useTileNavigation();
  const reduce = useReducedMotion();
  return <section data-lawoss-office-tools="" aria-label={t("lawoss.integrations.office_tools", locale)} className="space-y-3">
    {title ? <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-semibold tracking-tight text-dls-text">{t("lawoss.integrations.office_tools", locale)}</h2>
      <p className="text-xs text-dls-secondary">{t("lawoss.office.subtitle", locale)}</p>
    </div> : null}
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-2.5">
      {tiles.map((tile, index) => {
        const body = <>
          <span aria-hidden className="pointer-events-none absolute inset-x-0 -top-10 h-24 bg-[radial-gradient(closest-side,rgba(201,162,74,0.10),transparent)]" />
          <TileIcon tile={tile} />
          <span className="mt-3 block text-sm font-semibold text-dls-text">{tile.name}</span>
          <span className="block text-xs text-dls-secondary">{tile.subtitle}</span>
          <span className="mt-auto flex flex-wrap items-center gap-x-1.5 gap-y-1 pt-3 text-[11.5px] text-dls-secondary">
            {tile.status ? <>
              <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${DOT[tile.tone]}`} />
              <span data-lawoss-office-status={tile.tone} className="min-w-0 flex-1 truncate">{tile.status}</span>
            </> : null}
            {tile.cta ? <span className={`inline-flex basis-full items-center gap-0.5 font-semibold ${tile.tone === "todo" ? "text-[var(--lw-gold)]" : "text-dls-text"}`}>
              {tile.cta}<ChevronRight aria-hidden className="size-3.5" />
            </span> : null}
          </span>
        </>;
        const frame = "relative flex h-full min-h-40 w-full flex-col overflow-hidden rounded-[var(--lw-radius-xl)] border border-dls-border bg-dls-surface p-4 text-left";
        return <motion.li key={tile.id} data-lawoss-office-tool={tile.id} className="relative"
          initial={reduce ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: reduce ? 0 : index * 0.04, ease: [0.2, 0.7, 0.2, 1] }}>
          {tile.action ? <button type="button" onClick={() => go(tile.action)}
            className={`${frame} transition-[border-color,transform] hover:border-[rgba(201,162,74,0.4)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-safe:hover:-translate-y-0.5`}>{body}</button>
            : <div className={`${frame} opacity-70`}>{body}</div>}
          {tile.settings ? <button type="button" aria-label={t("lawoss.office.cta_manage", locale)} onClick={() => go({ kind: "detail", tool: tile.settings! })}
            className="absolute right-2.5 top-2.5 grid size-7 place-items-center rounded-full text-dls-secondary hover:bg-dls-hover hover:text-dls-text">
            <Settings2 aria-hidden className="size-4" />
          </button> : null}
        </motion.li>;
      })}
    </ul>
  </section>;
}

/**
 * Záložka „Nástroje kancelárie“: dlaždice hore; vybraný nástroj (`tool`) ukáže len svoju kartu s návratom.
 * Bez výberu sú pod dlaždicami ostatné karty (pamäť priečinka, zdroje), ako doteraz.
 */
export function OfficeToolsView({ tiles, details, children }: { tiles: readonly OfficeTile[]; details: Partial<Record<OfficeToolId, ReactNode>>; children?: ReactNode }) {
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const tool = params.get("tool") as OfficeToolId | null;
  const detail = tool ? details[tool] : undefined;
  if (detail) {
    return <div className="space-y-4" data-lawoss-office-detail={tool}>
      <button type="button" className="inline-flex items-center gap-1.5 text-sm text-dls-secondary hover:text-dls-text"
        onClick={() => setParams(previous => { const next = new URLSearchParams(previous); next.delete("tool"); return next; })}>
        <ArrowLeft aria-hidden className="size-4" />{t("lawoss.office.back", locale)}
      </button>
      {detail}
    </div>;
  }
  return <div className="space-y-6">
    <OfficeToolsGrid tiles={tiles} />
    {children}
  </div>;
}

/** Vstup z nastavení: stav dlaždíc a buď len mriežka (nad Marketplace), alebo celá záložka s kartami. */
export function LawossOfficeTools({ requests, details = {}, grid = false, children }: {
  requests: Requests; details?: Partial<Record<OfficeToolId, ReactNode>>; grid?: boolean; children?: ReactNode;
}) {
  const tiles = useOfficeTiles(requests);
  return grid ? <OfficeToolsGrid tiles={tiles} /> : <OfficeToolsView tiles={tiles} details={details}>{children}</OfficeToolsView>;
}
