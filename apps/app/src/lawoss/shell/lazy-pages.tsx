/** @jsxImportSource react */
/**
 * Obrazovky, ktoré pri štarte netreba: Nastavenia, prvé nastavenie, terminál a plochy skryté v alfe
 * (Back Office, kalendár, wiki, benchmark). Ich kód sa načíta z disku až pri prvom otvorení; Nastavenia
 * vopred v nečinnej chvíli po štarte. Načítaná obrazovka sa vykreslí priamo: React by inak po náhradnom
 * obsahu držal výsledok až 300 ms.
 */
import { lazy, Suspense, useState, type ComponentType } from "react";

function preloadablePage<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined;
  const preload = async () => (loaded = await load());
  const Lazy = lazy(async () => ({ default: await preload() }));
  function LazyPage(props: Props) {
    const [Ready] = useState(() => loaded);
    return Ready ? <Ready {...props} /> : <Suspense fallback={null}><Lazy {...props} /></Suspense>;
  }
  return { Page: LazyPage, preload };
}

const lazyPage = <Props extends object>(load: () => Promise<ComponentType<Props>>) => preloadablePage(load).Page;

const settingsRoute = preloadablePage(() => import("@/react-app/shell/settings-route").then((module) => module.SettingsRoute));
const settingsSurface = preloadablePage(() => import("@/react-app/shell/settings-route").then((module) => module.SettingsSurface));
export const SettingsRoute = settingsRoute.Page;
export const SettingsSurface = settingsSurface.Page;

/** Nastavenia načíta, keď appka po štarte nemá čo robiť; zlyhanie sa zopakuje pri otvorení. */
export function preloadSettingsWhenIdle() {
  if (typeof requestIdleCallback !== "function") return;
  requestIdleCallback(() => void Promise.all([settingsRoute.preload(), settingsSurface.preload()]).catch(() => undefined), { timeout: 5_000 });
}

export const EvalsPane = lazyPage(() => import("@/react-app/shell/evals-route").then((module) => module.EvalsPane));
export const BenchmarkView = lazyPage(() => import("@/react-app/domains/benchmark/benchmark-view").then((module) => module.BenchmarkView));
export const WelcomeRoute = lazyPage(() => import("@/react-app/shell/welcome-route").then((module) => module.WelcomeRoute));
export const TerminalDock = lazyPage(() => import("@/react-app/domains/session/terminal/terminal-dock").then((module) => module.TerminalDock));
export const BackOfficePage = lazyPage(() => import("@/react-app/domains/back-office/back-office-page").then((module) => module.BackOfficePage));
export const CalendarView = lazyPage(() => import("@/react-app/domains/calendar/calendar-view").then((module) => module.CalendarView));
export const WikiManager = lazyPage(() => import("@/react-app/domains/wiki/wiki-manager").then((module) => module.WikiManager));
export const WikiPane = lazyPage(() => import("@/react-app/domains/wiki/wiki-pane").then((module) => module.WikiPane));
export const WikiPagePicker = lazyPage(() => import("@/react-app/domains/wiki/wiki-page-picker").then((module) => module.WikiPagePicker));
