/** @jsxImportSource react */
import type { ReactElement } from "react";
import { Navigate } from "react-router-dom";
import { t } from "@/i18n";

import { ExperimentyPage } from "../domains/experimenty/experimenty-page";
import { NativeIntegrationsRedirect } from "../domains/marketplace/native-redirect";
import { LehotyPage } from "../domains/lehoty/lehoty-page";
import { NovySpisPage } from "../domains/novy-spis/novy-spis-page";
import { PrehladPage } from "../domains/prehlad/prehlad-page";
import { SpisPage } from "../domains/spis/spis-page";
import { PrveNastaveniePage } from "../domains/onboarding/prve-nastavenie-page";
import { TriagePage } from "../domains/roztriedenie/triage-page";
import { TRIAGE_PATH } from "../domains/roztriedenie/api";
import { TodayPage } from "../lite/pages/today-page";
import { ClientsPage } from "../lite/pages/clients-page";
import { LiteMatterPage } from "../lite/pages/matter-page";
import { InputsPage } from "../lite/pages/inputs-page";
import { MemoryPage } from "../lite/pages/memory-page";
import { CommentaryPage } from "../domains/commentary/commentary-page";
import { DataBoxMailPage } from "../domains/integrations/data-box-mail-page";
import { COMMENTARY_PATH, DATA_BOX_MAIL_PATH, LITE_CLIENTS_PATH, LITE_INPUTS_PATH, LITE_MATTER_PATH, LITE_TODAY_PATH, MEMORY_PATH, NEW_MATTER_PATH } from "../lite/links";
import { isExperimentHidden, isUpstreamRouteHidden } from "../feature-flags";
import { currentUiMode, type UiMode } from "../lite/ui-mode";
import { LawossLanding } from "../lite/landing";
import { publishedClientNav } from "../lite/client-nav";

/** Skrytý experiment (alfa) presmeruje na náhradu, inak ukáže svoju obrazovku. Staré odkazy tak nevedú do prázdna. */
const experiment = (id: string, element: ReactElement, replacement: string): ReactElement =>
  isExperimentHidden(id) ? <Navigate to={replacement} replace /> : element;

/**
 * Trasa upstreamu, ktorú alfa neprevzala (wiki, kalendár, plánované úlohy, Dashboards; spec 0017 S3),
 * presmeruje na úvodnú stránku režimu (`/dnes` v Lite, `/home` v Pro). Ostatné ukážu svoju obrazovku.
 */
export const upstreamRoute = (path: string, element: ReactElement): ReactElement =>
  isUpstreamRouteHidden(path) ? <LawossLanding /> : element;

/**
 * LAWOSS routes (fáza B) — mapped directly in the upstream app-root
 * (`LAWOSS_ROUTES.map(...)`, one 🟡 block) so upstream fallbacks keep working.
 */
export const LAWOSS_ROUTES: ReadonlyArray<{ path: string; element: ReactElement; title?: string }> = [
  { path: "/prehlad", element: <PrehladPage />, title: "lawoss.shell.overview" },
  { path: "/spis", element: <SpisPage />, title: "lawoss.shell.matter" },
  { path: "/lehoty", element: <LehotyPage />, title: "lawoss.shell.deadlines" },
  { path: "/konektory", element: <NativeIntegrationsRedirect from="/konektory" /> },
  { path: "/marketplace", element: <NativeIntegrationsRedirect from="/marketplace" /> },
  { path: "/experimenty", element: <ExperimentyPage />, title: "lawoss.shell.experiments" },
  { path: "/experimenty/novy-spis", element: experiment("view-novy-spis", <NovySpisPage />, NEW_MATTER_PATH), title: "lawoss.shell.new_matter" },
  { path: "/experimenty/prve-nastavenie", element: experiment("view-prve-nastavenie", <PrveNastaveniePage />, "/experimenty"), title: "lawoss.shell.setup" },
  // LAWOSS-lite - dostupné v obou režimech, v lite jsou výchozí navigací.
  { path: LITE_TODAY_PATH, element: <TodayPage />, title: "lawoss.lite.nav_today" },
  { path: LITE_CLIENTS_PATH, element: <ClientsPage />, title: "lawoss.lite.nav_clients" },
  { path: LITE_MATTER_PATH, element: <LiteMatterPage />, title: "lawoss.lite.nav_clients" },
  { path: LITE_INPUTS_PATH, element: <InputsPage />, title: "lawoss.lite.inputs_title" },
  { path: MEMORY_PATH, element: <MemoryPage />, title: "lawoss.lite.nav_memory" },
  { path: DATA_BOX_MAIL_PATH, element: <DataBoxMailPage />, title: "lawoss.datove_schranky.mail_title" },
  { path: COMMENTARY_PATH, element: <CommentaryPage />, title: "lawoss.commentary.nav_title" },
  // Roztriedenie dokumentov v skúšobnom klone (alfa): vstup z Klientov a z onboardingu po vytvorení klona.
  { path: TRIAGE_PATH, element: <TriagePage />, title: "lawoss.triage.title" },
];

/**
 * Bežný režim (alfa 14): stránka sa volá ako jej riadok v bočnom paneli („Lehoty a úlohy“), Pokročilý natívne.
 * Ten istý kľúč ako riadok (`lite-nav.tsx`), aby sa názvy nerozišli.
 */
const LITE_TITLES: Readonly<Record<string, string>> = { "/lehoty": "lawoss.lite.nav_deadlines_tasks" };

/** Header title for a LAWOSS screen in the shared shell, so it never reads as a chat. */
export function lawossRouteTitle(pathname: string, mode: UiMode = currentUiMode()): string | undefined {
  const key = (mode === "lite" ? LITE_TITLES[pathname] : undefined) ?? LAWOSS_ROUTES.find((route) => route.path === pathname)?.title;
  return key ? t(key) : undefined;
}

/**
 * Titulok okna obrazovky LAWOSS s parametrami trasy (alfa 14, spec-lehoty.md B3): Prípad v bežnom režime sa volá
 * názvom prípadu z údajov, ktoré už zverejnil bočný panel (nič sa nečíta); bez nich ostáva „Klienti a prípady“.
 */
export function lawossScreenTitle(pathname: string, search: string, mode: UiMode = currentUiMode(),
  nav: { data?: { matters: readonly { path: string; title: string }[] } } | null = publishedClientNav()): string | undefined {
  if (mode === "lite" && pathname === LITE_MATTER_PATH) {
    const path = new URLSearchParams(search).get("vec");
    const title = path === null ? undefined : nav?.data?.matters.find((matter) => matter.path === path)?.title.trim();
    if (title) return title;
  }
  return lawossRouteTitle(pathname, mode);
}
