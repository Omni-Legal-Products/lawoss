/** @jsxImportSource react */
/**
 * Prehľad Nastavení (MČ 22. 12. 2026): hľadanie, štyri dlaždice so skutočným stavom a karty v skupinách.
 * Nič sám nečíta z MCP ani od poskytovateľov: dostane, čo Nastavenia už majú; vlastné čítanie sú len profil
 * z onboardingu a YOLO (jeden dotaz pri otvorení, bez obnovovania). Neznámy stav sa prizná, nikdy sa nevydáva za hotový.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Landmark, Search, ShieldCheck, UserRound, X, Zap, type LucideIcon } from "lucide-react";
import type { AssistantIcon } from "@legalwork/types/main-assistant";
import type { McpStatusMap, SettingsTab } from "@/app/types";
import { isDesktopRuntime } from "@/app/utils";
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import { LANGUAGE_OPTIONS, t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { SettingsTabIcon, getSettingsTabDescription, getSettingsTabLabel } from "@/react-app/domains/settings/shell/settings-page";
import { CountUp, DrawnCheck } from "../../delight/delight";
import { HIDDEN_SETTINGS_TABS } from "../../feature-flags";
import { registersSummary, type RegistersSummary } from "../../lite/sidebar-model";
import { setUiMode, useUiMode } from "../../lite/ui-mode";
import { isSettingsTabVisible } from "../../lite/visibility";
import { loadYoloMode, type YoloMode } from "../yolo/yolo-mode";
import { SETTINGS_GROUPS, groupSettingsTabs, searchSettings } from "./settings-map";
import "./overview.css";

/** Stav, ktorý Nastavenia už poznajú. `null` = zatiaľ neznámy. */
export type SettingsLive = {
  providers: readonly string[] | null;
  registers: RegistersSummary | "none" | null;
  lawyer: string | null | undefined;
  yolo: YoloMode | null;
  version: string | null;
  /** Číslo novej verzie, keď je k dispozícii. */
  update: string | null;
  workspace: string | null;
};

type OverviewProps = {
  assistantIcon?: AssistantIcon;
  developerMode: boolean;
  client: LegalworkServerClient | null;
  baseUrl: string;
  providers: readonly string[] | null;
  /** Mapa stavov MCP, ktorú Nastavenia už načítali; `null`, kým nie je. */
  mcpStatuses: McpStatusMap | null;
  version: string | null;
  update: string | null;
  workspace: string | null;
  onNavigate: (path: string) => void;
};

/** Prázdna mapa po čítaní znamená, že žiadny register nie je pridaný; pred čítaním nevieme nič. */
export function registersState(statuses: McpStatusMap | null): SettingsLive["registers"] {
  if (!statuses) return null;
  const summary = registersSummary(statuses);
  return summary.state === "unknown" ? "none" : summary;
}

export function LawossSettingsOverview(props: OverviewProps) {
  const { client } = props;
  const profile = useQuery({
    queryKey: ["lawoss-onboarding-profile", props.baseUrl],
    enabled: Boolean(client), retry: false, staleTime: 0,
    queryFn: async () => (await client?.onboardingStatus())?.profile ?? null,
  });
  const yolo = useQuery({
    queryKey: ["lawoss-settings-yolo", props.baseUrl],
    enabled: Boolean(client), retry: false, staleTime: 0,
    queryFn: async () => client ? loadYoloMode(client) : null,
  });
  return <SettingsOverviewView assistantIcon={props.assistantIcon} developerMode={props.developerMode} onNavigate={props.onNavigate} live={{
    providers: props.providers,
    registers: registersState(props.mcpStatuses),
    lawyer: profile.isSuccess ? profile.data?.lawyerName?.trim() || null : undefined,
    yolo: yolo.data ?? null,
    version: props.version,
    update: props.update,
    workspace: props.workspace,
  }} />;
}

type Tone = "ok" | "todo" | "warn" | "unknown";
type Tile = { id: string; icon: LucideIcon; label: string; value: string; tone: Tone; tab: SettingsTab; path: string };

function modelValue(names: readonly string[]): string {
  const [first = "", ...rest] = names;
  return rest.length ? `${first} +${rest.length}` : first;
}

/** Štyri dlaždice; prvé tri treba nastaviť, štvrtá len ukazuje, ako agent koná. */
export function readinessTiles(live: SettingsLive, text: (key: string, params?: Record<string, string | number>) => string): Tile[] {
  const unknown = text("tile_unknown");
  const { providers, registers, lawyer, yolo } = live;
  const registersTile = (): Pick<Tile, "value" | "tone"> => {
    if (registers === null) return { value: unknown, tone: "unknown" };
    if (registers === "none") return { value: text("tile_registers_none"), tone: "todo" };
    switch (registers.state) {
      case "unknown": return { value: unknown, tone: "unknown" };
      case "ready": return { value: text("tile_registers_ready", { ready: registers.ready, total: registers.total }), tone: "ok" };
      case "starting": return { value: text("tile_registers_starting", { ready: registers.ready, total: registers.total }), tone: "unknown" };
      case "failing": return { value: text("tile_registers_failing", { count: registers.failing }), tone: "warn" };
    }
  };
  return [
    { id: "model", icon: Zap, label: text("tile_model"), tab: "ai", path: "ai",
      ...(providers === null ? { value: unknown, tone: "unknown" as const } : providers.length ? { value: modelValue(providers), tone: "ok" as const } : { value: text("tile_model_none"), tone: "todo" as const }) },
    { id: "registers", icon: Landmark, label: text("tile_registers"), tab: "extensions", path: registers === "none" ? "extensions" : "extensions/mcp", ...registersTile() },
    { id: "office", icon: UserRound, label: text("tile_office"), tab: "personalisation", path: "personalisation",
      ...(lawyer === undefined ? { value: unknown, tone: "unknown" as const } : lawyer ? { value: lawyer, tone: "ok" as const } : { value: text("tile_office_none"), tone: "todo" as const }) },
    { id: "approvals", icon: ShieldCheck, label: text("tile_approvals"), tab: "safety", path: "safety",
      ...(yolo === null ? { value: unknown, tone: "unknown" as const } : yolo.enabled ? { value: text("tile_approvals_yolo"), tone: "warn" as const } : { value: text("tile_approvals_ask"), tone: "ok" as const }) },
  ];
}

const SETUP_TILES: ReadonlySet<string> = new Set(["model", "registers", "office"]);

/** Živá hodnota vpravo na riadku karty. */
function rowValue(tab: SettingsTab, live: SettingsLive, language: string, text: (key: string, params?: Record<string, string | number>) => string): { value: string; tone?: "gold" | "warn" } | null {
  switch (tab) {
    case "ai": return live.providers?.length ? { value: modelValue(live.providers) } : null;
    case "extensions": return live.registers && live.registers !== "none" && (live.registers.state === "ready" || live.registers.state === "starting") ? { value: `${live.registers.ready}/${live.registers.total}` } : null;
    case "personalisation": return live.lawyer ? { value: live.lawyer } : null;
    case "permissions": return live.workspace ? { value: live.workspace } : null;
    case "safety": return live.yolo?.enabled ? { value: "YOLO", tone: "warn" } : null;
    case "appearance": return { value: language };
    case "updates": return live.update ? { value: text("value_update", { version: live.update }), tone: "gold" } : live.version ? { value: live.version } : null;
    default: return null;
  }
}

/** Karty, ktoré appka na tomto počítači má, bez ohľadu na Lite/Pro: hľadanie nájde aj pokročilé. */
function availableTabs(developerMode: boolean): SettingsTab[] {
  return SETTINGS_GROUPS.flatMap((group) => group.tabs).filter((tab) => !HIDDEN_SETTINGS_TABS.has(tab)
    && (tab !== "office-addins" || isDesktopRuntime()) && (tab !== "debug" || developerMode));
}

const describe = (tab: SettingsTab): string => (tab === "updates" ? t("settings.tab_description_updates_short") : getSettingsTabDescription(tab)).replace(/\.$/, "");

export function SettingsOverviewView({ live, onNavigate, developerMode, assistantIcon, initialQuery = "" }: { live: SettingsLive; onNavigate: (path: string) => void; developerMode: boolean; assistantIcon?: AssistantIcon; initialQuery?: string }) {
  const locale = useLocale();
  const mode = useUiMode();
  const [query, setQuery] = useState(initialQuery);
  const results = useRef<HTMLUListElement>(null);
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.settings.${key}`, locale, params);
  const all = availableTabs(developerMode);
  const visible = (tab: SettingsTab) => isSettingsTabVisible(tab, mode);
  const open = (tab: SettingsTab, path: string = tab) => {
    // Karta mimo bežného režimu: prepne sa do Pokročilého, inak by po otvorení chýbala v bočnom paneli.
    if (!visible(tab)) setUiMode("pro");
    onNavigate(path);
  };
  const language = LANGUAGE_OPTIONS.find((option) => option.value === locale)?.nativeName ?? locale;
  const hits = searchSettings(query, all, getSettingsTabLabel, describe, (key) => t(key, locale));
  const hidden = all.filter((tab) => !visible(tab)).length;
  const searching = query.trim().length > 0;

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
    if (event.key === "ArrowDown") { event.preventDefault(); results.current?.querySelector("button")?.focus(); }
    if (event.key === "Enter" && hits[0]) { event.preventDefault(); open(hits[0].tab); }
  };

  return <div className="lw-set" data-lawoss-settings="overview">
    <div className="lw-set-search">
      <Search aria-hidden size={17} />
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onSearchKey} autoComplete="off" spellCheck={false}
        aria-label={text("search_label")} placeholder={text("search_placeholder")} />
      {searching ? <button type="button" onClick={() => setQuery("")} aria-label={text("search_clear")} title={text("search_clear")}><X aria-hidden size={15} /></button> : null}
    </div>

    {searching ? <SearchResults ref={results} hits={hits} query={query.trim()} text={text} open={open} visible={visible} assistantIcon={assistantIcon} /> : <>
      <Readiness live={live} text={text} open={open} />
      <div className="lw-set-groups">
        {groupSettingsTabs(all.filter(visible)).map((group, index) => <section key={group.id} className="lw-set-group" data-group={group.id} style={{ animationDelay: `${60 + index * 50}ms` }} aria-labelledby={`lw-set-${group.id}`}>
          <h2 id={`lw-set-${group.id}`}>{t(group.label, locale)}</h2>
          <ul>
            {group.tabs.map((tab) => <li key={tab}>
              <Row tab={tab} title={getSettingsTabLabel(tab)} subtitle={describe(tab)} value={rowValue(tab, live, language, text)} assistantIcon={assistantIcon} onClick={() => open(tab)} />
            </li>)}
          </ul>
        </section>)}
      </div>
      {hidden > 0 ? <button type="button" className="lw-set-more" onClick={() => setUiMode("pro")} data-lawoss-settings-more="">
        <span>{text("advanced_more", { count: hidden })}</span><b>{text("advanced_show")}<ArrowRight aria-hidden size={14} /></b>
      </button> : null}
    </>}
  </div>;
}

type Text = (key: string, params?: Record<string, string | number>) => string;

function Row({ tab, title, subtitle, value, chip, assistantIcon, onClick }: { tab: SettingsTab; title: string; subtitle: string; value?: { value: string; tone?: "gold" | "warn" } | null; chip?: string; assistantIcon?: AssistantIcon; onClick: () => void }) {
  return <button type="button" className="lw-set-row" data-lw-delight={tab} onClick={onClick}>
    <span className="lw-set-icon" data-lw-icon=""><SettingsTabIcon tab={tab} assistantIcon={assistantIcon} className="size-[17px]" /></span>
    <span className="lw-set-text"><b>{title}</b><span>{subtitle}</span></span>
    {value ? <span className="lw-set-value" data-tone={value.tone} title={value.value}>{value.value}</span> : null}
    {chip ? <span className="lw-set-chip">{chip}</span> : null}
    <ArrowRight aria-hidden className="lw-set-arrow" size={15} />
  </button>;
}

function Readiness({ live, text, open }: { live: SettingsLive; text: Text; open: (tab: SettingsTab, path?: string) => void }) {
  const tiles = readinessTiles(live, text);
  const setup = tiles.filter((tile) => SETUP_TILES.has(tile.id));
  const todo = setup.filter((tile) => tile.tone === "todo" || tile.tone === "warn").length;
  const done = setup.filter((tile) => tile.tone === "ok").length;
  const state = todo > 0 ? "todo" : done === setup.length ? "ready" : "pending";
  return <section className="lw-set-ready" data-state={state} aria-labelledby="lw-set-ready">
    <div className="lw-set-ready-head">
      <Progress done={done} total={setup.length} ready={state === "ready"} />
      <div>
        <h2 id="lw-set-ready">{state === "ready" ? text("ready_title") : state === "todo" ? text("todo_title", { count: todo }) : text("pending_title")}</h2>
        <p>{state === "ready" ? text("ready_lead") : state === "todo" ? text("todo_lead") : text("pending_lead")}</p>
      </div>
    </div>
    <ul className="lw-set-tiles">
      {tiles.map((tile) => <li key={tile.id}><button type="button" className="lw-set-tile" data-tone={tile.tone} data-lawoss-settings-tile={tile.id} onClick={() => open(tile.tab, tile.path)}>
        <span className="lw-set-tile-top"><tile.icon aria-hidden size={15} />{tile.label}<i aria-hidden className="lw-set-dot" /></span>
        <b title={tile.value}>{tile.value}</b>
      </button></li>)}
    </ul>
  </section>;
}

/** Krúžok nastavených vecí; hotový sa zmení na dokreslenú pečať. */
function Progress({ done, total, ready }: { done: number; total: number; ready: boolean }): ReactNode {
  if (ready) return <span className="lw-set-seal"><DrawnCheck size={34} /></span>;
  return <span className="lw-set-ring">
    <svg width="46" height="46" viewBox="0 0 46 46" fill="none" aria-hidden>
      <circle cx="23" cy="23" r="20" />
      {done > 0 ? <circle className="lw-set-ring-value" cx="23" cy="23" r="20" pathLength={1} strokeDasharray={`${done / total} 1`} transform="rotate(-90 23 23)" /> : null}
    </svg>
    <span><CountUp id="settings-ready" value={done} />/{total}</span>
  </span>;
}

function SearchResults({ ref, hits, query, text, open, visible, assistantIcon }: { ref: React.Ref<HTMLUListElement>; hits: ReturnType<typeof searchSettings>; query: string; text: Text; open: (tab: SettingsTab) => void; visible: (tab: SettingsTab) => boolean; assistantIcon?: AssistantIcon }) {
  const move = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const index = buttons.findIndex((button) => button === document.activeElement);
    event.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };
  if (hits.length === 0) return <div className="lw-set-empty" role="status"><Search aria-hidden size={22} /><b>{text("search_empty", { query })}</b><span>{text("search_empty_hint")}</span></div>;
  return <ul ref={ref} className="lw-set-results" onKeyDown={move} data-lawoss-settings-results={hits.length}>
    {hits.map((hit) => {
      const whole = hit.key === hit.tab;
      return <li key={hit.key}><Row tab={hit.tab} title={hit.title} subtitle={whole ? describe(hit.tab) : getSettingsTabLabel(hit.tab)} chip={visible(hit.tab) ? undefined : text("advanced_chip")} assistantIcon={assistantIcon} onClick={() => open(hit.tab)} /></li>;
    })}
  </ul>;
}
