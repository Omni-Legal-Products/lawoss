import { useState } from "react";
import type { OfficeAddinActionResult, OfficeAddinAppId } from "@legalwork/types/desktop-ipc";

/** Aplikácia Office, do ktorej macOS nepustil zápis doplnku. Prežije reštart LAWOSS, ktorý si macOS po zmene prístupu vie vyžiadať. */
export type OfficeAccessDenied = { app: OfficeAddinAppId; /** Zamietnuté aj po „Skúsiť znova“. */ again: boolean };

const STORAGE_KEY = "lawoss.office-access-denied.v1";
const APP_IDS: readonly OfficeAddinAppId[] = ["word", "excel", "powerpoint"];

export function readOfficeAccessDenied(): OfficeAccessDenied | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    const app = APP_IDS.find((id) => id === stored);
    return app ? { app, again: false } : null;
  } catch {
    return null;
  }
}

function remember(app: OfficeAddinAppId | null) {
  try {
    if (app) window.localStorage.setItem(STORAGE_KEY, app);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Bez úložiska návod ostane len do zatvorenia obrazovky.
  }
}

/** Stav návodu po výsledku inštalácie. Iná aplikácia ani iná chyba cudzí návod nezruší. */
export function nextOfficeAccessDenied(
  current: OfficeAccessDenied | null,
  app: OfficeAddinAppId,
  result: Pick<OfficeAddinActionResult, "ok" | "reason">,
): OfficeAccessDenied | null {
  if (!result.ok && result.reason === "office_manifest_access_denied") return { app, again: current?.app === app };
  return result.ok && current?.app === app ? null : current;
}

export function useOfficeAccessDenied() {
  const [denied, setDenied] = useState(readOfficeAccessDenied);
  const update = (next: OfficeAccessDenied | null) => {
    remember(next?.app ?? null);
    setDenied(next);
  };
  return {
    denied,
    settle: (app: OfficeAddinAppId, result: OfficeAddinActionResult) => update(nextOfficeAccessDenied(denied, app, result)),
    dismiss: () => update(null),
  };
}
