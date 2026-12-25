/** @jsxImportSource react */
import { BookOpen, BrainCircuit, CalendarClock, CalendarDays, Mailbox, Search, UserPlus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { isMacPlatform } from "@/app/utils";
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { useClientNav } from "./client-nav";
import { COMMENTARY_PATH, DATA_BOX_MAIL_PATH, LEHOTY_PATH, LITE_CLIENTS_PATH, LITE_MATTER_PATH, LITE_TODAY_PATH, MEMORY_PATH, NEW_CLIENT_PATH } from "./links";
import { useOkfConnection } from "../okf/read-model";
import { dataBoxApi } from "../domains/integrations/datove-schranky";
import { dataBoxNavVisible, useDataBoxNavPreference } from "../domains/integrations/data-box-nav";
import { usePracticeJurisdiction } from "../domains/integrations/use-practice-jurisdiction";
import { restoreOfficeScope } from "./office-scope";
import { useCommentaryNews } from "../domains/commentary/use-commentary-news";
import { deadlineAttentionCount } from "./sidebar-model";
import { useUiMode, type UiMode } from "./ui-mode";

const OFFICE_PAGES = new Set([LITE_TODAY_PATH, LITE_CLIENTS_PATH, LITE_MATTER_PATH]);

/**
 * Rozsah kancelárie len v bežnom režime. Pokročilý drží výber priečinka v sidebare
 * (`officeWorkspace` v okf/read-model.ts, G2 19. 10. 2026: navigácia je v oboch režimoch).
 */
export function restoresOfficeScope(pathname: string, mode: UiMode): boolean {
  return mode === "lite" && OFFICE_PAGES.has(pathname);
}

type NavProps = {
  activePane?: boolean;
  /** Natívny „Nový chat“ z `app-sidebar.tsx`; len Pokročilý režim (bežný ho má pri klientovi, prípade a na ⌘N). */
  newChat?: ReactNode;
  /** Natívny dialóg hľadania (⌘K / Ctrl K). */
  onOpenSearch?: () => void;
};

/**
 * Horné riadky bočného panela.
 * - Bežný režim (alfa 14): Dnes · Lehoty a úlohy (počet po termíne a do 7 dní) · Pamäť (MČ 11. 12. 2026) · Hľadať. „Pridať klienta“ je „+“
 *   v hlavičke Klienti, nový chat pri klientovi, v prípade a cez ⌘N / Ctrl N.
 * - Pokročilý režim bez zmeny (MČ 19. 10. 2026): Dnes · Nový chat (natívny) · Pridať klienta.
 * Klienti a ich prípady sú v natívnej sekcii projektov pod tým (`client-nav.tsx`).
 */
export function LiteNav(props: NavProps) {
  const { pathname } = useLocation();
  const mode = useUiMode();
  // Návrat z konverzace na stránku kanceláře vrátí rozsah na kancelář (nová věc, nastavení); len v bežnom režime.
  useEffect(() => {
    if (!restoresOfficeScope(pathname, mode)) return;
    restoreOfficeScope().catch((failure: unknown) => console.warn("LAWOSS-lite: office scope", failure));
  }, [pathname, mode]);
  const deadlines = deadlineAttentionCount(useClientNav()?.data);
  return <LiteNavView {...props} mode={mode} deadlines={deadlines} dataBoxMail={useHasDataBoxes()} commentaryNews={useCommentaryNewsCount()} />;
}

/**
 * Pošta dátových schránok v paneli (MČ 15. 12. 2026): pri českej jurisdikcii natrvalo s výzvou na pripojenie a s vypnutím
 * v nastaveniach, pri slovenskej až po zapnutí v nastaveniach alebo po pripojení schránky (`data-box-nav.ts`).
 * Zoznam schránok sa číta bez prihlásenia do ISDS.
 */
function useHasDataBoxes(): boolean {
  const client = useOkfConnection().connection?.client ?? null;
  const jurisdiction = usePracticeJurisdiction();
  const preference = useDataBoxNavPreference();
  const [hasBox, setHasBox] = useState(false);
  useEffect(() => {
    if (!client?.hasDataBoxHostAccess) { setHasBox(false); return; }
    let current = true;
    dataBoxApi(client.lawossDataBoxRequest).list().then((boxes) => { if (current) setHasBox(boxes.length > 0); }, () => { if (current) setHasBox(false); });
    return () => { current = false; };
  }, [client]);
  return dataBoxNavVisible({ hostAccess: client?.hasDataBoxHostAccess === true, jurisdiction, hasBox, preference });
}

/** Odznak noviniek pri Komentároch; tu beží aj systémová notifikácia, lebo panel je v appke stále (MČ 16. 12. 2026). */
function useCommentaryNewsCount(): number {
  const client = useOkfConnection().connection?.client ?? null;
  const locale = useLocale();
  const { news } = useCommentaryNews(client, { locale, announce: true });
  return news ? news.items.length : 0;
}

const ROW_CLASS = "gap-3 text-sidebar-foreground/80 [&_svg]:size-[18px]";

export function LiteNavView(props: NavProps & { mode?: UiMode; deadlines?: number | null; dataBoxMail?: boolean; commentaryNews?: number }) {
  const locale = useLocale();
  const { pathname, search } = useLocation();
  const today = !props.activePane && pathname === LITE_TODAY_PATH;
  const todayRow = <SidebarMenuItem>
    <SidebarMenuButton isActive={today} className={ROW_CLASS} render={<NavLink to={LITE_TODAY_PATH} end data-lawoss-lite-nav="today" />}>
      <CalendarDays strokeWidth={1.5} />
      <span>{t("lawoss.lite.nav_today", locale)}</span>
    </SidebarMenuButton>
  </SidebarMenuItem>;
  const memoryRow = <SidebarMenuItem>
    <SidebarMenuButton isActive={!props.activePane && pathname === MEMORY_PATH} className={ROW_CLASS} render={<NavLink to={MEMORY_PATH} end data-lawoss-lite-nav="memory" />}>
      <BrainCircuit strokeWidth={1.5} />
      <span>{t("lawoss.lite.nav_memory", locale)}</span>
    </SidebarMenuButton>
  </SidebarMenuItem>;
  const mailActive = !props.activePane && pathname === DATA_BOX_MAIL_PATH;
  const mailRow = props.dataBoxMail ? <SidebarMenuItem>
    <SidebarMenuButton isActive={mailActive} className={ROW_CLASS} render={<NavLink to={DATA_BOX_MAIL_PATH} data-lawoss-lite-nav="data_box_mail" />}>
      <Mailbox strokeWidth={1.5} />
      <span className="min-w-0 flex-1 truncate">{t("lawoss.datove_schranky.mail_title", locale)}</span>
    </SidebarMenuButton>
  </SidebarMenuItem> : null;
  const commentaryRow = <SidebarMenuItem>
    <SidebarMenuButton isActive={!props.activePane && pathname === COMMENTARY_PATH} className={ROW_CLASS} render={<NavLink to={COMMENTARY_PATH} end data-lawoss-lite-nav="commentary" />}>
      <BookOpen strokeWidth={1.5} />
      <span className="min-w-0 flex-1 truncate">{t("lawoss.commentary.nav_title", locale)}</span>
      {props.commentaryNews ? <span className="lw-nav-meta" data-tone="accent" data-lawoss-lite-nav-count="commentary">
        <span aria-hidden>{props.commentaryNews}</span>
        <span className="sr-only">{t("lawoss.commentary.news.nav_count", locale, { count: props.commentaryNews })}</span>
      </span> : null}
    </SidebarMenuButton>
  </SidebarMenuItem>;
  if (props.mode === "lite") {
    const deadlinesActive = !props.activePane && pathname === LEHOTY_PATH && !new URLSearchParams(search).has("klient");
    const shortcut = isMacPlatform() ? "⌘K" : "Ctrl K";
    return <LiteNavGroup>
      {todayRow}
      <SidebarMenuItem>
        <SidebarMenuButton isActive={deadlinesActive} className={ROW_CLASS} render={<Link to={LEHOTY_PATH} aria-current={deadlinesActive ? "page" : undefined} data-lawoss-lite-nav="deadlines" />}>
          <CalendarClock strokeWidth={1.5} />
          <span className="min-w-0 flex-1 truncate">{t("lawoss.lite.nav_deadlines_tasks", locale)}</span>
          {props.deadlines ? <span className="lw-nav-meta" data-tone="warning" data-lawoss-lite-nav-count="">
            <span aria-hidden>{props.deadlines}</span>
            <span className="sr-only">{t("lawoss.lite.nav_deadlines_count", locale, { count: props.deadlines })}</span>
          </span> : null}
        </SidebarMenuButton>
      </SidebarMenuItem>
      {mailRow}
      {memoryRow}
      {commentaryRow}
      <SidebarMenuItem>
        <SidebarMenuButton className={ROW_CLASS} aria-haspopup="dialog" aria-keyshortcuts={isMacPlatform() ? "Meta+k" : "Control+k"} data-lawoss-lite-nav="search" onClick={props.onOpenSearch} disabled={!props.onOpenSearch}>
          <Search strokeWidth={1.5} />
          <span className="min-w-0 flex-1 truncate">{t("lawoss.lite.nav_search", locale)}</span>
          <kbd className="lw-nav-meta font-sans">{shortcut}</kbd>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </LiteNavGroup>;
  }
  // Pridať klienta: Link s aria-current z presnej adresy; NavLink porovnáva len cestu /welcome.
  const adding = !props.activePane && `${pathname}${search}` === NEW_CLIENT_PATH;
  return <LiteNavGroup>
    {todayRow}
    {mailRow}
    {props.newChat}
    <SidebarMenuItem>
      <SidebarMenuButton isActive={adding} className={ROW_CLASS} render={<Link to={NEW_CLIENT_PATH} aria-current={adding ? "page" : undefined} data-lawoss-lite-nav="add_client" />}>
        <UserPlus strokeWidth={1.5} />
        <span>{t("lawoss.lite.add_client", locale)}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
    {commentaryRow}
  </LiteNavGroup>;
}

function LiteNavGroup({ children }: { children: ReactNode }) {
  return (
    <SidebarGroup className="p-0 mac:titlebar-no-drag">
      <SidebarGroupContent>
        <SidebarMenu className="gap-0.5 px-2">{children}</SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
