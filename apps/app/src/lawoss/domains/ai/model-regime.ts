import { useSyncExternalStore } from "react";

/**
 * Režim, v ktorom advokát s modelom pracuje (návrh č. 101, uznesenie P SAK č. 12/4/2025, čl. 4). Je to jeho poznámka:
 * nič nepovoľuje, nič neblokuje a appka ho nikdy neurčí sama, ani pri miestnej adrese. Ukladá sa len na tomto počítači.
 */
export const MODEL_REGIMES = ["own_device", "processor", "client_consent"] as const;
export type ModelRegime = (typeof MODEL_REGIMES)[number];
export type ModelRegimeNote = { regime: ModelRegime; setAt: string };
/** `endpointMark` je odtlačok adresy zo servera; samotnú adresu rozhranie nedostáva. */
export type RegimeProvider = { id: string; source?: string; endpointMark?: string; localEndpoint?: boolean };

export const MODEL_REGIME_STORAGE_KEY = "lawoss.modelRegime";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isRegime = (value: unknown): value is ModelRegime => MODEL_REGIMES.some((regime) => regime === value);

/** Iné prihlásenie alebo iná adresa je iný účet, preto sa naň starý režim neprenesie. */
export const regimeKey = (provider: RegimeProvider): string => JSON.stringify([provider.id, provider.source ?? "", provider.endpointMark ?? ""]);

export function parseModelRegimes(raw: string | null): Record<string, ModelRegimeNote> {
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    if (!isRecord(value)) return {};
    return Object.fromEntries(Object.entries(value).flatMap(([key, note]) =>
      isRecord(note) && isRegime(note.regime) && typeof note.setAt === "string" && !Number.isNaN(Date.parse(note.setAt)) ? [[key, { regime: note.regime, setAt: note.setAt }]] : []));
  } catch {
    return {};
  }
}

const listeners = new Set<() => void>();
const read = (): string | null => {
  try { return globalThis.localStorage?.getItem(MODEL_REGIME_STORAGE_KEY) ?? null; } catch { return null; }
};

export function setModelRegime(provider: RegimeProvider, regime: ModelRegime | null, now = new Date()): void {
  const notes = parseModelRegimes(read());
  if (regime) notes[regimeKey(provider)] = { regime, setAt: now.toISOString() };
  else delete notes[regimeKey(provider)];
  try { globalThis.localStorage?.setItem(MODEL_REGIME_STORAGE_KEY, JSON.stringify(notes)); } catch { /* Bez úložiska ostane režim neurčený. */ }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === MODEL_REGIME_STORAGE_KEY || event.key === null) listener(); };
  listeners.add(listener);
  globalThis.window?.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); globalThis.window?.removeEventListener("storage", onStorage); };
}

export function useModelRegime(provider: RegimeProvider): ModelRegimeNote | null {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  return parseModelRegimes(raw)[regimeKey(provider)] ?? null;
}
