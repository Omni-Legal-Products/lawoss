/**
 * Pošta dátových schránok v ľavom paneli (MČ 15. 12. 2026):
 * - česká jurisdikcia: riadok je v paneli natrvalo a vyzve na pripojenie; v nastaveniach sa dá vypnúť (opt-out),
 * - slovenská jurisdikcia: riadok sa zobrazí až po zapnutí v nastaveniach (opt-in) alebo po pripojení schránky.
 * Voľba je lokálna voľba zariadenia (ako režim zobrazenia), nikdy súčasť klienta ani pamäte.
 */
import { useSyncExternalStore } from "react";

export type DataBoxNavPreference = "on" | "off";
export const DATA_BOX_NAV_STORAGE_KEY = "lawoss.dataBoxNav";

const listeners = new Set<() => void>();

function storage(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function isPreference(value: unknown): value is DataBoxNavPreference {
  return value === "on" || value === "off";
}

function read(): DataBoxNavPreference | null {
  try {
    const stored = storage()?.getItem(DATA_BOX_NAV_STORAGE_KEY);
    return isPreference(stored) ? stored : null;
  } catch { return null; }
}

let state: DataBoxNavPreference | null = read();

export function currentDataBoxNavPreference(): DataBoxNavPreference | null { return state; }

export function setDataBoxNavPreference(value: DataBoxNavPreference): void {
  if (!isPreference(value)) return;
  state = value;
  try { storage()?.setItem(DATA_BOX_NAV_STORAGE_KEY, value); } catch { /* platí aspoň pre túto reláciu */ }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== DATA_BOX_NAV_STORAGE_KEY) return;
    state = isPreference(event.newValue) ? event.newValue : null;
    listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function useDataBoxNavPreference(): DataBoxNavPreference | null {
  return useSyncExternalStore(subscribe, currentDataBoxNavPreference, () => null);
}

/** Test seam: znovu načíta úložisko ako po štarte appky. */
export function reloadDataBoxNavPreference(): void {
  state = read();
  for (const listener of listeners) listener();
}

export type DataBoxNavInput = {
  /** Appka vie schránky obslúžiť (desktop s hostiteľom). */
  hostAccess: boolean;
  /** Jurisdikcia praxe z onboardingu; neznáma sa správa ako slovenská (opt-in). */
  jurisdiction: string | null | undefined;
  /** Aspoň jedna pripojená schránka. */
  hasBox: boolean;
  preference: DataBoxNavPreference | null;
};

/** Predvolený stav bez výslovnej voľby: CZ áno, inak len s pripojenou schránkou. */
export function dataBoxNavDefault(input: Pick<DataBoxNavInput, "jurisdiction" | "hasBox">): boolean {
  return input.jurisdiction === "cz" || input.hasBox;
}

export function dataBoxNavVisible(input: DataBoxNavInput): boolean {
  if (!input.hostAccess) return false;
  if (input.preference === "on") return true;
  if (input.preference === "off") return false;
  return dataBoxNavDefault(input);
}
