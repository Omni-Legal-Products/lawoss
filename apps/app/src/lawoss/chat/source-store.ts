/**
 * LAWOSS (návrh č. 97): úradné texty citovaných ustanovení, spoločné pre odkaz v texte, zoznam zdrojov a panel.
 * Von ide len číslo predpisu, paragraf a deň; citát sa porovnáva tu, v okne.
 */
import { useSyncExternalStore } from "react";
import {
  OfficialTextResultSchema,
  citedSubsections,
  isDecisionTarget,
  sourceCitationKey,
  withoutSourceLinks,
  type CitedTarget,
  type OfficialTextResult,
  type SourceCitationTarget,
} from "@legalwork/types/lawoss-source-citation";
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import { findPoint, findQuoteIn, MIN_QUOTE_CHARS, quoteLength, type QuoteRange } from "./source-quote";

export type SourceClient = Pick<LegalworkServerClient, "lawossCommentaryRequest">;
/** `result: null` = server appky neodpovedal. */
type SourceEntry = { loading: boolean; result: OfficialTextResult | null };

const MAX_ENTRIES = 64;
const MAX_PARALLEL = 2;

const entries = new Map<string, SourceEntry>();
const queue: Array<() => Promise<void>> = [];
const listeners = new Set<() => void>();
let active = 0;
let version = 0;

function publish(key: string, entry: SourceEntry): void {
  entries.delete(key);
  entries.set(key, entry);
  for (const [oldest, value] of entries) {
    if (entries.size <= MAX_ENTRIES) break;
    if (!value.loading) entries.delete(oldest);
  }
  version++;
  for (const listener of [...listeners]) listener();
}

function drain(): void {
  while (active < MAX_PARALLEL) {
    const next = queue.shift();
    if (!next) return;
    active++;
    void next().finally(() => { active--; drain(); });
  }
}

function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Citácia zákona bez dňa sa číta k dnešku. */
export const datedTarget = (target: SourceCitationTarget): SourceCitationTarget & { date: string } =>
  ({ ...target, date: target.date ?? localToday() });

export const sourceKey = (target: CitedTarget): string => sourceCitationKey(isDecisionTarget(target) ? target : datedTarget(target));
export const sourceEntry = (target: CitedTarget): SourceEntry | undefined => entries.get(sourceKey(target));

export function subscribeSources(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useSources = (): number => useSyncExternalStore(subscribeSources, () => version, () => version);

function officialTextPath(target: CitedTarget): string {
  if (isDecisionTarget(target)) return `/decision-text?${new URLSearchParams({ reference: target.reference })}`;
  const { jurisdiction, number, year, provision, date } = datedTarget(target);
  return `/official-text?${new URLSearchParams({ jurisdiction, number, year, provision, date })}`;
}

/** Stiahne text raz. `urgent` (klik) predbehne kontroly na pozadí, `retry` zopakuje zlyhaný pokus. */
export function requestSource(client: SourceClient, target: CitedTarget, options: { urgent?: boolean; retry?: boolean } = {}): void {
  const key = sourceKey(target);
  const current = entries.get(key);
  if (current && (current.loading || !options.retry)) return;
  publish(key, { loading: true, result: null });
  const run = async () => {
    const result = await client.lawossCommentaryRequest<unknown>("GET", officialTextPath(target))
      .then((value) => OfficialTextResultSchema.parse(value), () => null)
      .catch(() => null);
    publish(key, { loading: false, result: result && { ...result, text: result.text?.normalize("NFC") ?? null } });
  };
  if (options.urgent) queue.unshift(run);
  else queue.push(run);
  drain();
}

export type SourceState = "match" | "mismatch" | "not_found" | "unverified" | "checking" | "unchecked";
export type SourceCheck = { state: SourceState; reason?: "unavailable" | "no_quote" | "plugin_missing" | "ambiguous"; ranges: QuoteRange[]; result: OfficialTextResult | null };

/** `label` je názov citácie; číslo odseku v ňom určí, ktorý výskyt opakovanej vety sa zvýrazní. Stav od neho nezávisí. */
export function checkSource(target: CitedTarget, quote: string | null, label = ""): SourceCheck {
  const entry = sourceEntry(target);
  const result = entry?.result ?? null;
  const base = { ranges: [], result };
  if (!entry) return { ...base, state: "unchecked" };
  if (entry.loading) return { ...base, state: "checking" };
  if (!result || result.status === "unavailable") return { ...base, state: "unverified", reason: "unavailable" };
  if (result.status === "plugin_missing" || result.status === "ambiguous") return { ...base, state: "unverified", reason: result.status };
  if (result.status !== "found" || !result.text) return { ...base, state: "not_found" };
  if (!quote || quoteLength(quote) < MIN_QUOTE_CHARS) return { ...base, ...pointOnly(target, result.text), state: "unverified", reason: "no_quote" };
  const ranges = findQuoteIn(result.text, quote, isDecisionTarget(target) ? [] : citedSubsections(label, target.provision));
  return ranges ? { state: "match", ranges, result } : { ...base, ...pointOnly(target, result.text), state: "mismatch" };
}

/** Citát chýba alebo nesedí: panel ukáže aspoň číslo citovaného bodu, stav sa tým nemení. */
function pointOnly(target: CitedTarget, text: string): { ranges: QuoteRange[] } {
  const point = isDecisionTarget(target) && target.point ? findPoint(text, target.point) : null;
  return { ranges: point ? [point] : [] };
}

/** Text do schránky: vlastné odkazy appky sa zmenia na úradnú adresu alebo len na názov citácie. */
export const textForClipboard = (text: string): string =>
  withoutSourceLinks(text, (target) => {
    const result = sourceEntry(target)?.result;
    return result?.status === "found" ? result.sourceUrl : null;
  });

export function resetSourcesForTest(): void {
  entries.clear();
  queue.length = 0;
}
