/**
 * LAWOSS: plochy zdedené z LegalWorku, ktoré v našom produkte nedávajú zmysel.
 *
 * Zámerne **skrývame, nemažeme**. Upstream kód ostáva na disku nedotknutý,
 * takže sync z upstreamu nemá na čom konfliktovať a prípadný návrat je zmena
 * jedného riadku tu.
 */

import { isLegalworkSourceEnabled } from "./domains/integrations/legalwork-source";

/** Záložky nastavení, ktoré sa nezobrazia. */
export const HIDDEN_SETTINGS_TABS: ReadonlySet<string> = new Set<string>([
  // Prihlásenie, plán a fakturácia dodávateľa upstreamu.
  "account",
  // Ich lokálny prepis reči; LAWOSS použije vlastné riešenie.
  "recorder",
  // Osobný Asistent upstreamu je súčasť predplatného Eigenwelt (CommercialSurface "assistant").
  "assistant",
  // v0.3.26: evidencia času a fakturačné pravidlá patria k Back Office platformy Eigenwelt.
  "time-tracking",
  "billing",
]);

/** Navigačné položky, ktoré nepatria do LAWOSS rozhrania. */
export const HIDDEN_SIDEBAR_ITEMS: ReadonlySet<string> = new Set<string>([
  "navRecorder",
  // v0.3.26: požiadavky klientov, Back Office a evidencia času sú služby platformy Eigenwelt (firemný server).
  "navRequests",
  "navBackOffice",
  "navTimeTracking",
]);

/**
 * Spec 0017 (časť 8.1, S3): plochy LegalWork v0.2.9, ktoré alfa neprevzala. Wiki, kalendár
 * (hlavný aj projektu, s widgetom lehôt na domove projektu), plánované úlohy a uložené pohľady
 * (Dashboards) sa skryjú pri vykreslení v Pro aj Lite a ich trasy presmerujú na úvodnú stránku
 * režimu. Kód upstreamu ostáva, nástroje agenta blokuje server (`apps/server/src/lawoss/hidden-upstream-tools.ts`).
 * Návrat: `false`.
 */
export const ALPHA_HIDE_UNADOPTED_UPSTREAM = true;

/** Položky hlavnej lišty a navigácie projektu z neprevzatých plôch. */
const UNADOPTED_UPSTREAM_SIDEBAR_ITEMS: ReadonlySet<string> = new Set<string>([
  "navWikis",
  "navCalendar",
  "navScheduled",
  "projectCalendar",
  // Alfa 13: Workflows a Vyhodnotenia (benchmark modelov) sú nástroje vývojárov upstreamu, nie advokáta.
  "navWorkflows",
  "navEvaluations",
]);

/** Pohľady projektu v bočnom paneli („+“) a na stránke projektu. */
// v0.3.26: Back Office (fakturácia a správa kancelárie Eigenwelt) alfa neprevzala.
const UNADOPTED_UPSTREAM_PROJECT_VIEWS: ReadonlySet<string> = new Set<string>(["calendar", "dashboards", "back-office"]);

/** Trasy neprevzatých plôch; platí pre adresu aj pre vzor trasy z `app-root.tsx`. */
const UNADOPTED_UPSTREAM_ROUTES: readonly RegExp[] = [
  /^\/wikis(?:\/|$)/,
  /^\/calendar$/,
  /^\/scheduled$/,
  /^\/workspace\/[^/]+\/(?:calendar|dashboards)$/,
  // v0.3.26: požiadavky klientov, Back Office a evidencia času (služby Eigenwelt).
  /^\/requests(?:\/|$)/,
  /^\/back-office(?:\/|$)/,
  /^\/time(?:\/|$)/,
];

/**
 * Balíky lehôt LegalWorku (DE, Anglicko a Wales, US) zapisuje server do globálnej knižnice skillov
 * (`DEADLINE_SKILLS` v `apps/server/src/calendar/deadline-rules.ts`). Kalendár a výpočet lehôt alfa
 * neprevzala, preto sú v katalógu integrácií predvolene skryté (nález N-A3-4, #255). Skill ostáva na
 * disku, „Zobraziť skryté“ ho ukáže a advokát ho môže odkryť. Zhodu názvov stráži
 * `tests/lawoss-skryte-balicky-lehot.test.ts`.
 */
const UNADOPTED_UPSTREAM_SKILLS: ReadonlySet<string> = new Set<string>([
  "de-civil-deadlines",
  "ew-civil-deadlines",
  "us-federal-civil-deadlines",
]);

/** Je skill v katalógu integrácií skrytý, kým ho advokát sám neodkryje? */
export const isSkillHiddenByDefault = (name: string): boolean =>
  ALPHA_HIDE_UNADOPTED_UPSTREAM && UNADOPTED_UPSTREAM_SKILLS.has(name);

/** Je navigačná položka (hlavná lišta, sekcia chatu, položka projektu) skrytá? */
export const isSidebarItemHidden = (item: string): boolean =>
  HIDDEN_SIDEBAR_ITEMS.has(item) ||
  (ALPHA_HIDE_UNADOPTED_UPSTREAM && UNADOPTED_UPSTREAM_SIDEBAR_ITEMS.has(item)) ||
  (item === "sectionSharedProjects" && isCommercialSurfaceHidden("shared-projects")) ||
  (item === "navAssistant" && isCommercialSurfaceHidden("assistant"));

/** Odstráni skryté navigačné položky a poradie zvyšku zachová. */
export const hideCommercialSidebarItems = <T extends string>(items: T[]): T[] =>
  items.filter((item) => !isSidebarItemHidden(item));

/** Pohľad projektu (`calendar`, `dashboards`) sa neponúka. */
export const isProjectViewHidden = (view: string): boolean =>
  ALPHA_HIDE_UNADOPTED_UPSTREAM && UNADOPTED_UPSTREAM_PROJECT_VIEWS.has(view);

/** Wiki (stránka a graf v ponuke „+“ bočného panela) sa neponúka. */
export const isWikiHidden = (): boolean => ALPHA_HIDE_UNADOPTED_UPSTREAM;

/**
 * Sekcia „Poskytovatelia modelu Decision (SystemOne)“ v Poskytovateľoch AI: modely s pravdepodobnosťami, ktoré
 * alfa nepoužíva a chránený režim ich aj tak odmieta (PATCHES.md, SystemOne). Test pred spustením 12. 11. 2026:
 * advokát ju videl ako nejasnú technickú položku.
 */
export const isDecisionModelHidden = (): boolean => ALPHA_HIDE_UNADOPTED_UPSTREAM;

/** Trasa neprevzatej plochy presmeruje na úvodnú stránku režimu. */
export const isUpstreamRouteHidden = (path: string): boolean =>
  ALPHA_HIDE_UNADOPTED_UPSTREAM && UNADOPTED_UPSTREAM_ROUTES.some((route) => route.test(path));

/** Odstráni skryté záložky a poradie zvyšku zachová. */
export const hideCommercialTabs = <T extends string>(tabs: T[]): T[] =>
  tabs.filter((tab) => !HIDDEN_SETTINGS_TABS.has(tab));

/** MCP servery, ktoré sa neponúkajú v rýchlom pripojení nikdy, ani so zapnutým zdrojom LegalWork. */
export const HIDDEN_QUICK_CONNECT_SERVERS: ReadonlySet<string> = new Set<string>([
  // LegalMemory je pamäťová appliance dodávateľa upstreamu. Naša pamäť je OKF.
  // Keď sa neponúkne na pripojenie, celý jeho subsystém ostane nečinný a
  // nemusíme strážiť ~25 miest, kde sa inak renderuje.
  "legalmemory",
]);

/**
 * Upstream položky rýchleho pripojenia (`serverName` z `MCP_QUICK_CONNECT_ALL`), ktoré
 * LAWOSS ponúka aj bez zdroja LegalWork. Zámerne prázdne (MČ 5. 10. 2026): zdroj LAWOSS
 * tvorí náš katalóg (`domains/marketplace/catalog.ts`) a pribalené nástroje (DOCX Redline,
 * PDF Tools). Všetko ostatné z upstreamu (vzdialené MCP tretích strán, Computer Use,
 * LegalWork UI, vstavaný Google Workspace, Voice Mode) patrí pod zdroj LegalWork, takže
 * nová upstream položka sa po synci sama nezobrazí. Pridáva sa vedome
 * (`docs/upstream-sync-checklist.md`).
 */
export const LAWOSS_QUICK_CONNECT_ALLOWLIST: ReadonlySet<string> = new Set<string>([]);

/**
 * Položka sa ponúkne, ak je na allowliste LAWOSS alebo je zapnutý zdroj LegalWork.
 * Skryté servery (LegalMemory) neodkryje ani zapnutý zdroj.
 */
export const isHiddenQuickConnect = (serverName: string): boolean =>
  HIDDEN_QUICK_CONNECT_SERVERS.has(serverName) ||
  (!LAWOSS_QUICK_CONNECT_ALLOWLIST.has(serverName) && !isLegalworkSourceEnabled());

/** Import skills z LegalQuants (GitHub) patrí pod zdroj LegalWork; bez neho sa nič neskenuje. */
export const isLegalQuantsHidden = (): boolean => !isLegalworkSourceEnabled();

/**
 * Komerčné plochy upstreamu, ktoré prerastajú do záložiek, ktoré si necháme.
 * `firm-hub` je platené firemné zdieľanie, `trial-notice` je výzva na
 * predplatné nad session, `premium-upsell` je ponuka Eigenwelt Plus
 * (prémiové modely prepisu reči), `eigenwelt-sign-in` je položka
 * „Eigenwelt Subscription" vo výbere poskytovateľov a `eigenwelt-trial` sú
 * výzvy na skúšobnú verziu / prihlásenie do platformy dodávateľa (lišta nad
 * composerom, migračný dialóg zrušenej bezplatnej vrstvy, posledný krok
 * onboardingu). Pripojenie vlastného modelu (Anthropic, OpenRouter, …) ostáva.
 * Spec 0017 (S5) natrvalo: `wiki-team` je zdieľanie a pripojenie tímovej wiki, `shared-projects`
 * sekcia Zdieľané projekty a `calendar-subscription` odber kalendára (odkaz vydáva Eigenwelt).
 * `assistant` je osobný Asistent upstreamu v0.3.0 (súčasť predplatného Eigenwelt Plus/Pro, úvodné okno,
 * ponuka plánov, položka bočného panela); bez účtu Eigenwelt by ukázal len výzvu na predplatné.
 */
type CommercialSurface =
  | "ai-plans"
  | "firm-hub"
  | "trial-notice"
  | "premium-upsell"
  | "eigenwelt-account"
  | "eigenwelt-sign-in"
  | "eigenwelt-trial"
  | "wiki-team"
  | "shared-projects"
  | "calendar-subscription"
  | "assistant"
  | "support";

const HIDDEN_COMMERCIAL_SURFACES: ReadonlySet<CommercialSurface> = new Set<CommercialSurface>([
  "ai-plans",
  "firm-hub",
  "trial-notice",
  "premium-upsell",
  "eigenwelt-account",
  "eigenwelt-sign-in",
  "wiki-team",
  "shared-projects",
  "calendar-subscription",
  "eigenwelt-trial",
  "assistant",
  // v0.3.26: hlásenie problému a otázky podpore Eigenwelt (SupportMenu); LAWOSS má vlastné hlásenie z alfy.
  "support",
]);

export const isCommercialSurfaceHidden = (surface: CommercialSurface): boolean =>
  HIDDEN_COMMERCIAL_SURFACES.has(surface);

/**
 * Prihlásenie predplatným ChatGPT (OpenAI OAuth) je v LAWOSS vždy dostupné.
 * Upstream #211 ho ponúka len pri pripojenom účte Eigenwelt s `org_management`,
 * čo by pri skrytom účte Eigenwelt zrušilo každú OpenAI OAuth metódu.
 */
export const allowChatGptSubscription = (upstreamAllowed: boolean): boolean =>
  isCommercialSurfaceHidden("eigenwelt-account") || upstreamAllowed;

/**
 * Analytika je natrvalo vypnutá (MČ 5. 10. 2026). `app/lib/analytics.ts` nemá
 * kľúč, adresu ani sieťové volanie a prepínač sa nezobrazí nikde: v onboardingu,
 * v Nastaveniach > Súkromie ani na upstream uvítacej obrazovke. Nie je to voľba
 * na jeden riadok: návrat by vyžadoval nové rozhodnutie a vrátenie `analytics.ts`.
 */
export const isAnalyticsChoiceHidden = (): boolean => true;

/**
 * Prepínač „Aktualizovať zoznam modelov online“ v Nastaveniach > Súkromie sa nezobrazí
 * (nález N-A7-15). Katalóg modelov sa zo siete nesťahuje nikdy (MČ 5. 10. 2026,
 * `apps/server/src/lawoss/engine-network.ts`): `GET /model-catalog/settings` v `server.ts`
 * vracia stále `onlineUpdatesEnabled: false` a zapnutie odmietne 409. Prepínač bol mŕtvy
 * a jeho popis sľuboval sťahovanie zoznamu od Eigenweltu.
 */
export const isModelCatalogUpdatesHidden = (): boolean => true;

/**
 * Cloudový prepis Gemini (upstream v0.2.12) sa v UI nezobrazuje (MČ 8. 11. 2026).
 * Vyžaduje účet Eigenwelt a zvuk by odchádzal do cloudu; ponuka modelov, výber
 * zdroja prepisu ani zhrnutie stretnutia z cloudu sa preto neponúkajú.
 */
export const isCloudTranscriptionHidden = (): boolean => true;

/**
 * Je záložka nastavení skrytá? Onboarding sa pýta rovnako ako zoznam záložiek:
 * krok, ktorý zapína funkciu, ku ktorej sa používateľ potom nikde nedostane,
 * je slepá ulička.
 */
export const isHiddenSettingsTab = (tab: string): boolean => HIDDEN_SETTINGS_TABS.has(tab);

/**
 * Alfa: experimenty, ktoré testeri nevidia (MČ 5. 10. 2026). „Nový spis“ (U1):
 * k novej veci vedie len formulár z onboardingu (`NEW_MATTER_PATH`), agentový
 * sprievodca je skrytý v bočnom paneli, v zozname experimentov, v dialógu
 * „Pridať priečinok“ aj v prázdnom stave stránky Spis. „Prvé nastavenie“ (U2)
 * sa ruší, kód ostáva do neskoršieho upratania. Návrat: vyprázdniť množinu.
 */
export const ALPHA_HIDDEN_EXPERIMENTS: ReadonlySet<string> = new Set<string>([
  "view-novy-spis",
  "view-prve-nastavenie",
]);

export const isExperimentHidden = (id: string): boolean => ALPHA_HIDDEN_EXPERIMENTS.has(id);

/**
 * Alfa: režim „Mapovať bez zápisu“ pri pripojení existujúceho priečinka klienta sa nezobrazuje
 * (MČ 5. 10. 2026). Testeri vyberajú medzi skúšobným klonom (predvolený) a bezpečným doplnením.
 * Kód aj serverová cesta ostávajú. Návrat: `false`.
 */
export const ALPHA_HIDE_MAP_WITHOUT_WRITING = true;

/** Režimy pripojenia existujúceho priečinka v poradí ponuky; predvolený je prvý (skúšobný klon). */
export const visibleExistingClientModes = <T extends string>(modes: readonly T[]): T[] =>
  modes.filter((mode) => !(ALPHA_HIDE_MAP_WITHOUT_WRITING && mode === "map"));

/**
 * Alfa: viditeľné upozornenie, že ide o testovaciu verziu (MČ 19. 10. 2026). Pruh nad obsahom LAWOSS
 * sa skryje tlačidlom „Rozumiem“ do najbližšieho spustenia; v kroku Priečinok onboardingu ostáva vždy.
 * Návrat: `false`.
 */
export const ALPHA_NOTICE = true;
