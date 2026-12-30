/**
 * LAWOSS (návrh č. 98): sadzby ECB a ČNB pre kartu úroku z omeškania.
 *
 * Základ je tabuľka v appke. Pri použití sa najviac raz denne obnoví z verejných rozhraní; von nejde nič o spise.
 * Odpoveď, ktorá nenadväzuje na tabuľku v appke, sa odmietne a ostane posledná overená tabuľka s jej dátumom.
 */
import type { KeyRate, KeyRateTable, KeyRates } from "@legalwork/types/lawoss-late-interest";
import { BUNDLED_KEY_RATES, isIsoDay } from "./source-citation-runtime.js";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const ECB_URL = "https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.MRR_FR.LEV?format=csvdata&detail=dataonly&startPeriod=";
const CNB_URL = "https://www.cnb.cz/cs/casto-kladene-dotazy/.galleries/vyvoj_repo_historie.txt";
const FRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 6_000;
const MAX_BYTES = 512 * 1024;

const isRate = (rate: number): boolean => Number.isFinite(rate) && rate >= -1 && rate <= 30;

/** Dopíše zmeny sadzby za poslednú overenú tabuľku. Denný rad ECB má hodnotu na každý deň. */
export function ecbTable(csv: string, known: KeyRateTable): KeyRateTable {
  const [header = "", ...lines] = csv.trim().split(/\r?\n/);
  const columns = header.split(",");
  const period = columns.indexOf("TIME_PERIOD");
  const value = columns.indexOf("OBS_VALUE");
  if (period < 0 || value < 0) throw new Error("ECB: unexpected header");
  const rows = lines.map((line): KeyRate => {
    const cells = line.split(",");
    const from = cells[period] ?? "";
    const rate = Number(cells[value] || Number.NaN);
    if (!isIsoDay(from) || !isRate(rate)) throw new Error("ECB: unexpected row");
    return { from, rate };
  }).sort((left, right) => left.from.localeCompare(right.from));
  const first = rows[0];
  const last = rows[rows.length - 1];
  const entries = [...known.entries];
  if (!first || !last || first.from !== known.confirmedUntil || first.rate !== entries[entries.length - 1]?.rate) {
    throw new Error("ECB: the series does not continue the known rates");
  }
  for (const row of rows) if (row.rate !== entries[entries.length - 1]?.rate) entries.push(row);
  return { entries, confirmedUntil: last.from };
}

/** Súbor ČNB má len zmeny (`20261106|4,00`), preto platí ku dňu stiahnutia. */
export function cnbTable(text: string, known: KeyRateTable, today: string): KeyRateTable {
  const all = text.trim().split(/\r?\n/).slice(1).map((line): KeyRate => {
    const match = /^(\d{4})(\d{2})(\d{2})\|(-?\d+(?:,\d+)?)$/.exec(line.trim());
    const from = match ? `${match[1]}-${match[2]}-${match[3]}` : "";
    const rate = match ? Number(match[4]?.replace(",", ".")) : Number.NaN;
    if (!isIsoDay(from) || !isRate(rate)) throw new Error("CNB: unexpected row");
    return { from, rate };
  });
  const entries = all.filter((entry) => entry.from >= (known.entries[0]?.from ?? "")).sort((left, right) => left.from.localeCompare(right.from));
  if (!known.entries.every((entry, index) => entries[index]?.from === entry.from && entries[index]?.rate === entry.rate)) {
    throw new Error("CNB: the file does not continue the known rates");
  }
  return { entries, confirmedUntil: today > known.confirmedUntil ? today : known.confirmedUntil };
}

async function readText(fetchImpl: FetchLike, url: string): Promise<string> {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "text/csv, text/plain" } });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error("Response is too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

export class KeyRateService {
  private rates: KeyRates = BUNDLED_KEY_RATES;
  private nextCheck = 0;
  private pending: Promise<KeyRates> | null = null;

  constructor(private readonly fetchImpl: FetchLike = fetch, private readonly now: () => number = Date.now) {}

  current(): Promise<KeyRates> {
    if (this.pending) return this.pending;
    if (this.now() < this.nextCheck) return Promise.resolve(this.rates);
    this.pending = this.refresh().finally(() => { this.pending = null; });
    return this.pending;
  }

  private async refresh(): Promise<KeyRates> {
    const known = this.rates;
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const [ecb, cnb] = await Promise.allSettled([
      readText(this.fetchImpl, `${ECB_URL}${known.ecb.confirmedUntil}`).then((text) => ecbTable(text, known.ecb)),
      readText(this.fetchImpl, CNB_URL).then((text) => cnbTable(text, known.cnb, today)),
    ]);
    this.rates = { ecb: ecb.status === "fulfilled" ? ecb.value : known.ecb, cnb: cnb.status === "fulfilled" ? cnb.value : known.cnb };
    this.nextCheck = this.now() + (ecb.status === "fulfilled" && cnb.status === "fulfilled" ? FRESH_MS : RETRY_MS);
    return this.rates;
  }
}
