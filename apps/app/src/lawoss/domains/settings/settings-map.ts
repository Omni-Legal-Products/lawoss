/**
 * Jedna mapa Nastavení (MČ 22. 12. 2026: „nastavenia a features prehľadne a užitočne“). Bočný panel, úzka ponuka
 * aj prehľad berú skupiny odtiaľto, takže sa nemôžu rozísť. Čo sa smie ukázať, ďalej rozhodujú
 * `getWorkspaceSettingsTabs()`/`getGlobalSettingsTabs()` (skryté plochy, Lite/Pro, desktop).
 */
import type { SettingsTab } from "@/app/types";

export type SettingsGroupId = "tools" | "office" | "trust" | "app";

/** Poradie skupín aj kariet je poradie na obrazovke. */
export const SETTINGS_GROUPS: readonly { id: SettingsGroupId; label: string; tabs: readonly SettingsTab[] }[] = [
  { id: "tools", label: "lawoss.settings.group_tools", tabs: ["ai", "assistant", "extensions", "skills", "recorder"] },
  { id: "office", label: "lawoss.settings.group_office", tabs: ["personalisation", "office-addins", "tabular-review", "account", "billing", "time-tracking"] },
  { id: "trust", label: "lawoss.settings.group_trust", tabs: ["permissions", "safety", "environment", "preferences"] },
  { id: "app", label: "lawoss.settings.group_app", tabs: ["appearance", "shell", "notifications", "updates", "debug"] },
];

export type SettingsGroup = { id: SettingsGroupId; label: string; tabs: SettingsTab[] };

/** Rozdelí povolené karty do skupín. Karta, ktorú mapa nepozná (nová z upstreamu), skončí v „Aplikácia“, nikdy nezmizne. */
export function groupSettingsTabs(allowed: readonly SettingsTab[]): SettingsGroup[] {
  const known = new Set(SETTINGS_GROUPS.flatMap((group) => group.tabs));
  return SETTINGS_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    tabs: [
      ...group.tabs.filter((tab) => allowed.includes(tab)),
      ...(group.id === "app" ? allowed.filter((tab) => !known.has(tab)) : []),
    ],
  })).filter((group) => group.tabs.length > 0);
}

/** Slová pre hľadanie, ktoré nie sú v názve ani popise karty. */
const TAB_KEYWORDS: Partial<Record<SettingsTab, string>> = {
  ai: "lawoss.settings.kw_ai",
  extensions: "lawoss.settings.kw_extensions",
  skills: "lawoss.settings.kw_skills",
  personalisation: "lawoss.settings.kw_personalisation",
  "office-addins": "lawoss.settings.kw_office_addins",
  "tabular-review": "lawoss.settings.kw_review",
  permissions: "lawoss.settings.kw_permissions",
  safety: "lawoss.settings.kw_safety",
  environment: "lawoss.settings.kw_environment",
  preferences: "lawoss.settings.kw_preferences",
  appearance: "lawoss.settings.kw_appearance",
  shell: "lawoss.settings.kw_shell",
  notifications: "lawoss.settings.kw_notifications",
  updates: "lawoss.settings.kw_updates",
};

/** Konkrétne voľby vnútri kariet: hľadanie ich nájde podľa názvu, ktorý je na karte. */
const DEEP_ENTRIES: readonly { tab: SettingsTab; title: string }[] = [
  { tab: "ai", title: "lawoss.ocr.title" },
  { tab: "extensions", title: "lawoss.ai_boundaries.title" },
  { tab: "extensions", title: "lawoss.slovensko_sk.title" },
  { tab: "extensions", title: "lawoss.datove_schranky.title" },
  { tab: "personalisation", title: "lawoss.integrations.author.title" },
  { tab: "personalisation", title: "lawoss.integrations.office.title" },
  { tab: "personalisation", title: "personalisation.system_prompt_title" },
  { tab: "personalisation", title: "personalisation.personality" },
  { tab: "safety", title: "lawoss.yolo.title" },
  { tab: "preferences", title: "settings.hide_app_title" },
  { tab: "shell", title: "settings.customization.task_suggestions" },
  { tab: "shell", title: "cost.show_costs" },
  { tab: "shell", title: "settings.show_model_reasoning" },
  { tab: "shell", title: "workspace.open_window" },
  { tab: "notifications", title: "settings.notifications_system" },
  { tab: "updates", title: "settings.background_checks_title" },
  { tab: "updates", title: "settings.auto_update_title" },
];

export type SettingsHit = { key: string; tab: SettingsTab; title: string };
type Words = (key: string) => string;

/** Bez diakritiky a veľkých písmen: „priecinky“ nájde „Prístup k priečinkom“. */
export const foldText = (value: string): string => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const SHORT_WORD = 4;
/** Slovo z hľadania sedí na začiatok slova v texte; dlhšie slovo aj po skrátení o koncovku (skloňovanie). */
function matches(haystack: readonly string[], needle: string): boolean {
  const stem = needle.length > SHORT_WORD + 1 ? needle.slice(0, -1) : needle;
  return haystack.some((word) => word.startsWith(needle) || (stem !== needle && word.startsWith(stem)));
}
const wordsOf = (value: string): string[] => foldText(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Najprv karty (názov pred popisom a kľúčovými slovami), potom konkrétne voľby. */
export function searchSettings(query: string, tabs: readonly SettingsTab[], label: (tab: SettingsTab) => string, describe: (tab: SettingsTab) => string, words: Words): SettingsHit[] {
  const needles = wordsOf(query);
  if (needles.length === 0) return [];
  const hits: (SettingsHit & { rank: number })[] = [];
  for (const tab of tabs) {
    const title = wordsOf(label(tab));
    const keywords = TAB_KEYWORDS[tab];
    const all = [...title, ...wordsOf(describe(tab)), ...(keywords ? wordsOf(words(keywords)) : [])];
    if (!needles.every((needle) => matches(all, needle))) continue;
    hits.push({ key: tab, tab, title: label(tab), rank: needles.every((needle) => matches(title, needle)) ? 0 : 1 });
  }
  for (const entry of DEEP_ENTRIES) {
    if (!tabs.includes(entry.tab)) continue;
    const title = words(entry.title);
    if (needles.every((needle) => matches(wordsOf(title), needle))) hits.push({ key: `${entry.tab}:${entry.title}`, tab: entry.tab, title, rank: 2 });
  }
  return hits.sort((a, b) => a.rank - b.rank).map(({ rank: _rank, ...hit }) => hit);
}
