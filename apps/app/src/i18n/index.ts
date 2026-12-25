import { BRAND_NAME, UPSTREAM_BRAND_NAME } from "../lawoss/branding";
import { desktopSystemLanguages, preferredSystemLanguage } from "../lawoss/i18n/system-language";
export const LANGUAGE_PREF_KEY = "legalwork.language";

/**
 * Supported languages.
 *
 * Only fully translated languages ship. `locales/` still holds partial
 * ja/zh/vi/pt-BR/th/fr/ca/es/ru files from an earlier pass (all under 50%
 * translated); they are deliberately not registered here, so they appear
 * neither in the Settings picker nor in auto-detection. To bring one back,
 * finish its translation and add it to `Language`, `LANGUAGES`,
 * `LANGUAGE_OPTIONS`, `TRANSLATIONS` and `pluralRulesByLanguage` below, plus
 * `COMPLETE` in `scripts/i18n-check.ts`.
 */
export type Language = "en" | "de" | "sk" | "cs";
export type Locale = Language;

/**
 * What the user picked in Settings. `"system"` means "follow the OS/browser
 * language", which is also the default for a fresh install.
 */
export type LanguagePreference = Language | "system";

export const SYSTEM_LANGUAGE: LanguagePreference = "system";

/**
 * All supported languages - single source of truth. Drives the Settings
 * picker AND auto-detection, so the two can never disagree.
 */
export const LANGUAGES: Language[] = ["en", "de", "sk", "cs"];

/**
 * Language options for UI - single source of truth
 */
export const LANGUAGE_OPTIONS = [
  { value: "en" as Language, label: "English", nativeName: "English" },
  { value: "de" as Language, label: "German", nativeName: "Deutsch" },
  { value: "sk" as Language, label: "Slovak", nativeName: "Slovenčina" },
  { value: "cs" as Language, label: "Czech", nativeName: "Čeština" },
] as const;

/**
 * LAWOSS: translation maps, registered per language. The main window loads only the language in use
 * (`loadLanguage`); other entries and tests import `lawoss/i18n/all-languages` and get all of them at once.
 */
const TRANSLATIONS: Partial<Record<Language, Record<string, string>>> = {};
export const registerTranslations = (language: Language, strings: Record<string, string>) => {
  TRANSLATIONS[language] = strings;
};

const LANGUAGE_PACKS: Record<Language, () => Promise<{ default: Record<string, string> }>> = {
  en: () => import("../lawoss/i18n/packs/en"),
  de: () => import("../lawoss/i18n/packs/de"),
  sk: () => import("../lawoss/i18n/packs/sk"),
  cs: () => import("../lawoss/i18n/packs/cs"),
};
export const loadLanguage = async (language: Language): Promise<void> => {
  if (TRANSLATIONS[language]) return;
  registerTranslations(language, (await LANGUAGE_PACKS[language]()).default);
};

/**
 * Type guard to validate if a value is a Language
 * Replaces long chains like: value === "en" || value === "zh"
 */
export const isLanguage = (value: unknown): value is Language => {
  return typeof value === "string" && LANGUAGES.includes(value as Language);
};

export const isLanguagePreference = (value: unknown): value is LanguagePreference => {
  return value === SYSTEM_LANGUAGE || isLanguage(value);
};

/* ------------------------------------------------------------------ */
/*  System language detection                                          */
/* ------------------------------------------------------------------ */

/**
 * Map a single BCP-47 tag onto a supported language, or null when we ship no
 * translation for it. Matching is case-insensitive and tries the full tag
 * first, then the primary subtag ("de-AT" -> "de").
 *
 * A regional locale (say "pt-BR") would also need an alias table here so a
 * bare "pt" resolves to it; with only "en" and "de" shipping, the primary
 * subtag is enough.
 */
export const matchLanguageTag = (tag: string): Language | null => {
  const normalized = tag.trim().toLowerCase();
  if (!normalized) return null;

  const exact = LANGUAGES.find((language) => language.toLowerCase() === normalized);
  if (exact) return exact;

  const primary = normalized.split("-")[0];
  return LANGUAGES.find((language) => language.toLowerCase().split("-")[0] === primary) ?? null;
};

/**
 * The language the OS/browser asks for. LAWOSS: the desktop OS language list
 * from the main process (Electron's `navigator.languages` only carries the app
 * locale), else `navigator.languages`; Slovak or Czech anywhere in the list
 * wins, otherwise the first supported entry, and "sk" when none is shipped.
 */
export const detectSystemLanguage = (): Language => {
  const desktop = desktopSystemLanguages();
  const tags = desktop ?? (typeof navigator === "undefined"
    ? []
    : Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language]);

  const supported: Language[] = [];
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const matched = matchLanguageTag(tag);
    if (matched) supported.push(matched);
  }

  // LAWOSS: SK/CS kdekoľvek v zozname má prednosť, bez podporovaného jazyka slovenčina (lawoss/i18n/system-language.ts).
  return preferredSystemLanguage(supported, "sk");
};

/* ------------------------------------------------------------------ */
/*  Current locale + subscriptions                                     */
/* ------------------------------------------------------------------ */

let localeValue: Language = "en";
let preferenceValue: LanguagePreference = SYSTEM_LANGUAGE;

const listeners = new Set<() => void>();

/**
 * Subscribe to locale changes. Returns an unsubscribe function, so this plugs
 * straight into `useSyncExternalStore`.
 */
export const subscribeLocale = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const notify = () => {
  for (const listener of listeners) listener();
};

/**
 * Get current locale
 */
export const currentLocale = (): Language => locale();
function locale(): Language {
  return localeValue;
}

/**
 * The stored Settings choice: an explicit language, or "system" when the app
 * follows the OS/browser.
 */
export const currentLanguagePreference = (): LanguagePreference => preferenceValue;

/** LAWOSS: the language asked for last; a slower load of an earlier choice must not win over it. */
let requestedLocale: Language = "en";
const applyLocale = (next: Language) => {
  requestedLocale = next;
  if (TRANSLATIONS[next]) return showLocale(next);
  void loadLanguage(next)
    .then(() => { if (requestedLocale === next) showLocale(next); })
    .catch((error) => console.warn(`Failed to load language: ${next}`, error));
};

const showLocale = (next: Language) => {
  const changed = localeValue !== next;
  localeValue = next;

  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("lang", next);
  }

  if (changed) notify();
};

/**
 * The firm's language while its policy sets one: it shows over the member's
 * choice, which applies again once this is null.
 */
let firmLanguage: Language | null = null;
const resolvedLocale = (): Language =>
  firmLanguage ?? (preferenceValue === SYSTEM_LANGUAGE ? detectSystemLanguage() : preferenceValue);
export const setFirmLanguage = (language: Language | null) => {
  if (firmLanguage === language) return;
  firmLanguage = language;
  applyLocale(resolvedLocale());
};

/**
 * LAWOSS: počiatočný stav modulu (angličtina, voľba „Systém“, bez jazyka kancelárie) pre testy appky;
 * volá ho `apps/app/test-preload-lawoss.ts` pred a po každom teste, aby jazyk neprešiel do ďalšieho súboru.
 */
export const resetLocaleForTests = () => {
  firmLanguage = null;
  preferenceValue = SYSTEM_LANGUAGE;
  applyLocale("en");
};

/**
 * Set locale and persist to localStorage
 */
export const setLocale = (newLocale: Language) => {
  if (!isLanguage(newLocale)) {
    console.warn(`Invalid locale: ${newLocale}, falling back to "en"`);
    newLocale = "en";
  }

  setLanguagePreference(newLocale);
};

/**
 * Persist the Settings choice. `"system"` drops the stored override so the app
 * follows the OS/browser language from now on.
 */
export const setLanguagePreference = (preference: LanguagePreference) => {
  if (!isLanguagePreference(preference)) {
    console.warn(`Invalid language preference: ${preference}, falling back to "system"`);
    preference = SYSTEM_LANGUAGE;
  }

  const previousPreference = preferenceValue;
  preferenceValue = preference;

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LANGUAGE_PREF_KEY, preference);
    } catch (e) {
      console.warn("Failed to persist language preference:", e);
    }
  }

  applyLocale(resolvedLocale());
  // The resolved locale can be unchanged (picking "German" while the system is
  // already German), but the Settings row still has to redraw.
  if (previousPreference !== preference) notify();
};

/**
 * Resolve a translation entry with the locale → English → null fallback chain.
 */
const lookupEntry = (loc: Language, candidateKey: string): string | null => {
  if (TRANSLATIONS[loc]?.[candidateKey]) return TRANSLATIONS[loc][candidateKey];
  if (loc !== "en" && TRANSLATIONS.en?.[candidateKey]) return TRANSLATIONS.en[candidateKey];
  return null;
};

const pluralRulesByLanguage: Record<Language, Intl.PluralRules> = {
  en: new Intl.PluralRules("en"),
  de: new Intl.PluralRules("de"),
  sk: new Intl.PluralRules("sk"),
  cs: new Intl.PluralRules("cs"),
};
const pluralRule = (loc: Language, count: number): Intl.LDMLPluralRule => {
  return pluralRulesByLanguage[loc].select(count);
};

/**
 * Pick the right key variant for a count. Tries `${key}_zero` (only when count === 0),
 * then `${key}_${rule}` (e.g. `_one` / `_other`), then `${key}_other`, then the bare
 * key. Each candidate runs through the locale → English fallback so an
 * untranslated key still resolves to the English `_one` / `_other` variant.
 */
const resolvePluralKey = (loc: Language, key: string, count: number): string => {
  const candidates: string[] = [];
  if (count === 0) candidates.push(`${key}_zero`);
  candidates.push(`${key}_${pluralRule(loc, count)}`, `${key}_other`, key);

  for (const candidate of candidates) {
    if (lookupEntry(loc, candidate) !== null) return candidate;
  }
  return key;
};

/* ------------------------------------------------------------------ */
/*  LAWOSS: substitúcia mena značky                                    */
/* ------------------------------------------------------------------ */

/**
 * LAWOSS: upstream reťazce hovoria o LegalWorku. Namiesto prepísania 229
 * hodnôt v `en.ts` — čo by pri každom synce konfliktovalo na 229 miestach —
 * sa meno nahrádza na jednom mieste, pri výdaji textu. Nové upstream reťazce
 * sú tým pokryté automaticky.
 *
 * Nahrádza sa iba presný tvar `LegalWork`. Identifikátory ako
 * `legalwork-server` alebo `LEGALWORK_DEV_MODE` sa v UI nezobrazujú a ich
 * prepis by rozbil beh.
 */
export const applyBrandName = (text: string): string => text.replaceAll(UPSTREAM_BRAND_NAME, BRAND_NAME);

/**
 * Kľúče, kde `LegalWork` popisuje **cudzí produkt alebo jeho autora**, nie náš.
 * Prepísať ich na LAWOSS by bolo vecne nepravdivé.
 */
export const BRAND_EXEMPT_KEYS: ReadonlySet<string> = new Set<string>([
  // „…from Eigenwelt Labs, the makers of LegalWork." — veta o dodávateľovi
  // ich vlastného LegalMemory, nie o nás.
  "mcp.quick_connect_legalmemory_desc",
]);

/**
 * Translation function with fallback behavior.
 * - Locale fallback: target language → English → key itself.
 * - Plural fallback: when params include a numeric `count`, the lookup picks
 *   `${key}_one` / `${key}_other` (or `${key}_zero` when count === 0) per
 *   `Intl.PluralRules`, and falls back to the bare key when no variants exist.
 */
type TranslationParams = Record<string, string | number> & { lng?: Language };

export const t = (
  key: string,
  paramsOrLocale?: TranslationParams | Language,
  legacyParams?: Record<string, string | number>,
): string => {
  const params = legacyParams ?? (typeof paramsOrLocale === "string" ? undefined : paramsOrLocale);
  const loc: Language = typeof paramsOrLocale === "string"
    ? paramsOrLocale
    : isLanguage(params?.lng)
      ? params.lng
      : locale();

  const lookupKey =
    typeof params?.count === "number" ? resolvePluralKey(loc, key, params.count) : key;

  const result = lookupEntry(loc, lookupKey);
  if (result === null) return key;

  // LAWOSS: značka sa nahrádza raz, pred dosadením parametrov, aby hodnota
  // parametra nemohla substitúciu spustiť ani obísť.
  const branded = BRAND_EXEMPT_KEYS.has(key) ? result : applyBrandName(result);

  if (!params) return branded;

  // Interpolate the original template once. Callback results are literal:
  // replacement tokens ($&, $`, $') and braces in user data are not syntax.
  return branded.replace(/\{([^{}]+)\}/g, (placeholder, name: string) =>
    name !== "lng" && Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
};

/**
 * Initialize locale from localStorage, falling back to the OS/browser language
 * when the user has never picked one (or picked "System"). A stored language
 * we no longer ship fails the guard and falls back to detection.
 * Call this during app initialization.
 */
const listeningWindows = new WeakSet<Window>();

export const initLocale = (): Language => {
  if (typeof window === "undefined") {
    return "en";
  }

  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(LANGUAGE_PREF_KEY);
  } catch (e) {
    console.warn("Failed to read language preference:", e);
  }

  const previousPreference = preferenceValue;
  preferenceValue = isLanguagePreference(stored) ? stored : SYSTEM_LANGUAGE;
  const resolved = resolvedLocale();
  applyLocale(resolved);
  if (previousPreference !== preferenceValue) notify();

  if (!listeningWindows.has(window)) {
    listeningWindows.add(window);
    window.addEventListener("languagechange", () => {
      if (preferenceValue === SYSTEM_LANGUAGE) applyLocale(resolvedLocale());
    });
    window.addEventListener("storage", (event) => {
      if (event.key !== null && event.key !== LANGUAGE_PREF_KEY) return;
      // A different Electron window can change the same UI preference. Re-read
      // storage without writing it back, so the event cannot form a loop.
      try {
        if (event.storageArea !== null && event.storageArea !== window.localStorage) return;
        initLocale();
      } catch {
        // Some browser privacy modes deny access to localStorage.
      }
    });
  }

  return resolved;
};

/**
 * LAWOSS: start of the main window. Resolves once the strings of the chosen language are in place, so nothing
 * paints raw keys. English, the fallback for untranslated upstream strings, follows when the window is idle.
 */
export const startLocale = async (): Promise<void> => {
  const chosen = initLocale();
  try {
    await loadLanguage(chosen);
  } catch (error) {
    console.warn(`Failed to load language: ${chosen}`, error);
    await loadLanguage("en");
    showLocale("en");
    return;
  }
  applyLocale(resolvedLocale());
  if (chosen === "en") return;
  const loadFallback = () => void loadLanguage("en").catch((error) => console.warn("Failed to load English", error));
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(loadFallback, { timeout: 5_000 });
  else window.setTimeout(loadFallback, 1_000);
};
