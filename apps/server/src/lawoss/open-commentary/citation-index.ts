import type {
  CommentaryCitationCoverage,
  CommentaryCitationMatch,
  CommentaryJurisdiction,
  CommentaryResolveResponse,
} from "@legalwork/types/open-commentary";
import { parseJurisdictionFilter, type OpenCommentaryDb } from "./db.js";
import { normalizeProvisionKey } from "./parser.js";
import type { FetchLike } from "./sync.js";

export const CITATION_INDEX_BASE = "https://lexaurinthedog.github.io/open-commentary-index";
const ALLOWED_HOSTS = new Set(["lexaurinthedog.github.io"]);
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const LAW_INDEX_TTL_MS = 24 * 60 * 60 * 1000;
const META_CATALOG_KEY = "citation_index_catalog_v1";
const META_LAW_PREFIX = "citation_index_law_v1:";

interface RawCatalogEntry {
  jurisdiction?: string;
  law?: string;
  abbreviation?: string;
  description?: string;
  total?: number;
  json?: string;
  sources?: Record<string, { commit?: string; stale?: boolean; metadata?: string[] }>;
}

interface RawLawEntry {
  jurisdiction?: string;
  law?: string;
  abbreviation?: string;
  type?: string;
  number?: string;
  title?: string;
  heading?: string;
  repository?: string;
  file?: string;
  anchor?: string;
  path?: string;
  width?: number;
  coverage?: CommentaryCitationCoverage;
  url?: string;
  source?: string;
  alternatives?: Array<{
    repository?: string;
    heading?: string;
    url?: string;
  }>;
}

interface RawLawPayload {
  entries?: RawLawEntry[];
}

interface CachedJsonEnvelope<T> {
  fetchedAt: string;
  etag?: string;
  data: T;
}

export interface ParsedCitationQuery {
  raw: string;
  jurisdictionHint: "cz" | "sk" | null;
  provisionType: "section" | "article" | null;
  romanSection: string | null;
  number: string | null;
  lawTerm: string;
  lawNumber: string | null;
}

function assertSafeIndexUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || !ALLOWED_HOSTS.has(url.hostname) || url.username || url.password) {
    throw new Error(`Blocked untrusted citation index URL: ${url.origin}`);
  }
  return url;
}

export function foldCitationText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim();
}

export function parseCitationQuery(query: string): ParsedCitationQuery {
  const rawFolded = foldCitationText(query)
    .replace(/\s*\/\s*/g, "/")
    .replace(/\blistiny\b/g, "listina")
    .replace(/\bustavy\b/g, "ustava");

  const jurisdictionHint: "cz" | "sk" | null = /\b(?:sk|z\.?\s*z\.?|zb\.?)\b/.test(rawFolded)
    ? "sk"
    : /\b(?:cz|cr|sb\.?)\b/.test(rawFolded)
      ? "cz"
      : null;

  const romanMatch = /\bcl\.?\s*(i{1,3})\b/.exec(rawFolded);
  const withoutRoman = romanMatch ? rawFolded.replace(romanMatch[0], " ") : rawFolded;
  const provMatch = /(§|cl\.?|clanek|clanok|clanky)\s*(\d+[a-z]{0,4})\b/.exec(withoutRoman);

  let number: string | null = provMatch ? provMatch[2]!.toLowerCase() : null;
  let provisionType: "section" | "article" | null = provMatch
    ? provMatch[1]!.startsWith("§")
      ? "section"
      : "article"
    : null;

  let termSource = provMatch ? withoutRoman.replace(provMatch[0], " ") : withoutRoman;
  const lawNumberMatch = /\b(\d{1,5}\/\d{4})\b/.exec(termSource);
  const lawNumber = lawNumberMatch ? lawNumberMatch[1]! : null;

  // Allow bare trailing/leading provision number when combined with explicit law identifier, e.g. "OZ 2910" or "89/2012 2910"
  if (!number) {
    const cleanedForNum = termSource.replace(/\b\d{1,5}\/\d{4}\b/, " ");
    const bareNum = /\b(\d+[a-z]{0,4})\b/.exec(cleanedForNum);
    const remainingWithoutBare = bareNum ? cleanedForNum.replace(bareNum[0], " ") : cleanedForNum;
    if (bareNum && remainingWithoutBare.replace(/\b(?:sb\.?|z\.?\s*z\.?|zb\.?|cz|sk)\b/g, "").trim()) {
      number = bareNum[1]!.toLowerCase();
      termSource = termSource.replace(bareNum[0], " ");
    }
  }

  if (romanMatch && provMatch?.[1]?.startsWith("§")) {
    provisionType = "section";
  }

  const lawTerm = termSource
    .replace(/\b(?:sb\.?|z\.?\s*z\.?|zb\.?|cz|sk|cr)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    raw: query,
    jurisdictionHint,
    provisionType,
    romanSection: romanMatch ? romanMatch[1]!.toUpperCase() : null,
    number,
    lawTerm,
    lawNumber,
  };
}

function repoFromFullName(fullName: string | undefined): string {
  if (!fullName) return "";
  const parts = fullName.split("/");
  return parts[parts.length - 1] ?? fullName;
}

function mapProvisionKey(entry: RawLawEntry): string {
  if (entry.coverage === "shared" && entry.heading) {
    return normalizeProvisionKey(entry.heading);
  }
  const num = (entry.number ?? "").toLowerCase();
  if (entry.type === "article") return `cl-${num}`;
  return num || normalizeProvisionKey(entry.heading ?? "");
}

function mapProvisionLabel(entry: RawLawEntry): string {
  const num = entry.number ?? "";
  if (entry.type === "article") return `Čl. ${num}`;
  if (entry.type?.startsWith("section-")) {
    const roman = entry.type.split("-")[1] ?? "";
    return roman ? `Čl. ${roman} § ${num}` : `§ ${num}`;
  }
  return `§ ${num}`;
}

export class OpenCommentaryCitationIndex {
  private readonly db: OpenCommentaryDb;
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private catalogInFlight: Promise<{ items: RawCatalogEntry[]; stale: boolean }> | null = null;
  private readonly lawInFlight = new Map<string, Promise<RawLawPayload | null>>();

  constructor(
    db: OpenCommentaryDb,
    fetchImpl: FetchLike = fetch,
    baseUrl: string = CITATION_INDEX_BASE,
  ) {
    this.db = db;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  private async fetchJsonCached<T>(
    metaKey: string,
    url: string,
    ttlMs: number,
  ): Promise<{ data: T | null; stale: boolean }> {
    const raw = await this.db.getMeta(metaKey);
    let cached: CachedJsonEnvelope<T> | null = null;
    if (raw) {
      try {
        cached = JSON.parse(raw) as CachedJsonEnvelope<T>;
      } catch {
        cached = null;
      }
    }
    const age = cached?.fetchedAt ? Date.now() - Date.parse(cached.fetchedAt) : Number.POSITIVE_INFINITY;
    if (cached && Number.isFinite(age) && age < ttlMs) {
      return { data: cached.data, stale: false };
    }

    try {
      const safe = assertSafeIndexUrl(url);
      const headers: Record<string, string> = {
        Accept: "application/json",
        "User-Agent": "LAWOSS-OpenCommentary",
      };
      if (cached?.etag) headers["If-None-Match"] = cached.etag;
      const response = await this.fetchImpl(safe.toString(), {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 304 && cached) {
        const refreshed: CachedJsonEnvelope<T> = {
          fetchedAt: new Date().toISOString(),
          etag: cached.etag,
          data: cached.data,
        };
        await this.db.setMeta(metaKey, JSON.stringify(refreshed));
        return { data: cached.data, stale: false };
      }
      if (!response.ok) {
        return cached ? { data: cached.data, stale: true } : { data: null, stale: true };
      }
      const data = (await response.json()) as T;
      const next: CachedJsonEnvelope<T> = {
        fetchedAt: new Date().toISOString(),
        etag: response.headers.get("etag") ?? undefined,
        data,
      };
      await this.db.setMeta(metaKey, JSON.stringify(next));
      return { data, stale: false };
    } catch {
      return cached ? { data: cached.data, stale: true } : { data: null, stale: true };
    }
  }

  async getCatalog(): Promise<{ items: RawCatalogEntry[]; stale: boolean }> {
    if (this.catalogInFlight) return this.catalogInFlight;
    this.catalogInFlight = (async () => {
      const allRes = await this.fetchJsonCached<RawCatalogEntry[]>(
        META_CATALOG_KEY,
        `${this.baseUrl}/catalog-all.json`,
        CATALOG_TTL_MS,
      );
      if (Array.isArray(allRes.data) && allRes.data.length > 0) {
        return { items: allRes.data, stale: allRes.stale };
      }

      // Fallback before catalog-all.json is deployed or if split catalogs are served:
      const [czRes, skRes] = await Promise.all([
        this.fetchJsonCached<RawCatalogEntry[]>(`${META_CATALOG_KEY}:cz`, `${this.baseUrl}/catalog.json`, CATALOG_TTL_MS),
        this.fetchJsonCached<RawCatalogEntry[]>(`${META_CATALOG_KEY}:sk`, `${this.baseUrl}/sk/catalog.json`, CATALOG_TTL_MS),
      ]);
      const merged = [
        ...(Array.isArray(czRes.data) ? czRes.data.map((item) => ({ ...item, jurisdiction: item.jurisdiction ?? "CZ" })) : []),
        ...(Array.isArray(skRes.data) ? skRes.data.map((item) => ({ ...item, jurisdiction: item.jurisdiction ?? "SK" })) : []),
      ];
      return { items: merged, stale: czRes.stale || skRes.stale };
    })().finally(() => {
      this.catalogInFlight = null;
    });
    return this.catalogInFlight;
  }

  async getLawIndex(item: RawCatalogEntry): Promise<RawLawPayload | null> {
    if (!item.json || !item.law) return null;
    const jur = (item.jurisdiction ?? "CZ").toLowerCase();
    const key = `${jur}:${item.law}`;
    const existing = this.lawInFlight.get(key);
    if (existing) return existing;

    const promise = (async () => {
      const rel = item.json!.replace(/^\/+/, "");
      const { data } = await this.fetchJsonCached<RawLawPayload>(
        `${META_LAW_PREFIX}${key}`,
        `${this.baseUrl}/${rel}`,
        LAW_INDEX_TTL_MS,
      );
      return data;
    })().finally(() => {
      this.lawInFlight.delete(key);
    });
    this.lawInFlight.set(key, promise);
    return promise;
  }

  private filterCatalog(
    items: readonly RawCatalogEntry[],
    parsed: ParsedCitationQuery,
    jurisdictionParam?: string,
  ): RawCatalogEntry[] {
    const allowedJur = new Set(parseJurisdictionFilter(jurisdictionParam));
    const pool = items.filter((item) => {
      const jur = (item.jurisdiction ?? "CZ").toLowerCase();
      if (parsed.jurisdictionHint && jur !== parsed.jurisdictionHint) return false;
      if (allowedJur.size > 0 && !allowedJur.has(jur)) return false;
      return true;
    });

    if (!parsed.lawTerm && !parsed.lawNumber) {
      return [];
    }

    const exact = pool.filter((item) => {
      const abbr = foldCitationText(item.abbreviation ?? "");
      const law = foldCitationText(item.law ?? "");
      if (parsed.lawNumber && law === parsed.lawNumber) return true;
      if (parsed.lawTerm && (abbr === parsed.lawTerm || law === parsed.lawTerm)) return true;
      return false;
    });
    if (exact.length > 0) return exact;

    if (!parsed.lawTerm) return [];
    const tokens = parsed.lawTerm.split(/\s+/).filter(Boolean);
    return pool.filter((item) => {
      const hay = foldCitationText(
        `${item.abbreviation ?? ""} ${item.law ?? ""} ${item.description ?? ""}`,
      );
      return tokens.every((tok) => hay.includes(tok));
    });
  }

  private matchEntry(entry: RawLawEntry, parsed: ParsedCitationQuery): boolean {
    if (!parsed.number) return false;
    const entryNum = (entry.number ?? "").toLowerCase();
    if (entryNum !== parsed.number) return false;
    const entryType = entry.type ?? "section";
    if (parsed.provisionType === "article" && entryType !== "article") return false;
    if (parsed.provisionType === "section" && !entryType.startsWith("section")) return false;
    if (parsed.romanSection && entryType !== `section-${parsed.romanSection}`) return false;
    return true;
  }

  async resolve(options: {
    q: string;
    jurisdiction?: string;
    limit?: number;
  }): Promise<CommentaryResolveResponse> {
    const query = options.q.trim();
    const limit = Math.max(1, Math.min(20, options.limit ?? 8));
    if (!query) {
      return { query: options.q, items: [], catalogCount: 0, stale: false };
    }

    const parsed = parseCitationQuery(query);
    if (!parsed.number) {
      return { query, items: [], catalogCount: 0, stale: false };
    }

    const catalog = await this.getCatalog();
    const matchingLaws = this.filterCatalog(catalog.items, parsed, options.jurisdiction).slice(0, 6);
    if (matchingLaws.length === 0) {
      return { query, items: [], catalogCount: catalog.items.length, stale: catalog.stale };
    }

    const payloads = await Promise.all(matchingLaws.map((lawItem) => this.getLawIndex(lawItem)));
    const matches: Array<{ score: number; match: CommentaryCitationMatch }> = [];

    for (let i = 0; i < matchingLaws.length; i++) {
      const cat = matchingLaws[i]!;
      const payload = payloads[i];
      if (!payload?.entries) continue;

      const jur = ((cat.jurisdiction ?? "cz").toLowerCase() === "sk" ? "sk" : "cz") as CommentaryJurisdiction;
      for (const entry of payload.entries) {
        if (!this.matchEntry(entry, parsed)) continue;
        const repo = repoFromFullName(entry.repository);
        if (!repo) continue;
        const coverage: CommentaryCitationCoverage = entry.coverage ?? "individual";
        const pathRel = (entry.path ?? "").replace(/^\/+/, "");
        const coverageScore = coverage === "individual" ? 0 : coverage === "shared" ? 1 : 2;
        const exactAbbrScore =
          foldCitationText(cat.abbreviation ?? "") === parsed.lawTerm ||
          (parsed.lawNumber !== null && cat.law === parsed.lawNumber)
            ? 0
            : 5;

        matches.push({
          score: exactAbbrScore + coverageScore + i,
          match: {
            jurisdiction: jur,
            law: cat.law ?? "",
            abbreviation: cat.abbreviation ?? "",
            lawTitle: cat.description?.split(/[—–-]/)[0]?.trim() || cat.abbreviation || cat.law || repo,
            repo,
            provisionKey: mapProvisionKey(entry),
            provisionLabel: mapProvisionLabel(entry),
            heading: entry.heading ?? entry.title ?? mapProvisionLabel(entry),
            chapterFile: entry.file ?? "",
            coverage,
            indexUrl: pathRel ? `${this.baseUrl}/${pathRel}` : this.baseUrl,
            githubUrl: entry.url ?? `https://github.com/LexaurinTheDog/${encodeURIComponent(repo)}`,
            sourceUrl: entry.source ?? entry.url ?? `https://github.com/LexaurinTheDog/${encodeURIComponent(repo)}`,
            alternatives: (entry.alternatives ?? [])
              .map((alt) => ({
                repo: repoFromFullName(alt.repository),
                heading: alt.heading ?? "",
                githubUrl: alt.url ?? "",
              }))
              .filter((alt) => alt.repo.length > 0),
          },
        });
      }
    }

    matches.sort((a, b) => a.score - b.score);
    return {
      query,
      items: matches.slice(0, limit).map((item) => item.match),
      catalogCount: catalog.items.length,
      stale: catalog.stale,
    };
  }

  /**
   * Ak používateľ klikne na § z rozsahu spoločného výkladu (napr. § 1246 v § 1245–1246),
   * vráti kľúč prvého ustanovenia rozsahu uloženého v SQLite cache.
   */
  async findSharedProvisionKey(repo: string, provisionKey: string): Promise<string | null> {
    const cleanKey = provisionKey.trim().toLowerCase();
    const isArticle = cleanKey.startsWith("cl-");
    const num = isArticle ? cleanKey.slice(3) : cleanKey;
    if (!num) return null;

    const catalog = await this.getCatalog();
    const lawItem = catalog.items.find((item) =>
      Object.keys(item.sources ?? {}).some((full) => repoFromFullName(full) === repo),
    );
    if (!lawItem) return null;

    const payload = await this.getLawIndex(lawItem);
    const entry = payload?.entries?.find((candidate) => {
      if ((candidate.number ?? "").toLowerCase() !== num) return false;
      const entryType = candidate.type ?? "section";
      if (isArticle && entryType !== "article") return false;
      if (!isArticle && !entryType.startsWith("section")) return false;
      return repoFromFullName(candidate.repository) === repo;
    });
    if (!entry) return null;
    const mapped = mapProvisionKey(entry);
    return mapped && mapped !== cleanKey ? mapped : null;
  }
}
