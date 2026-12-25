import type { CommentaryJurisdiction, PrimaryVerificationResult } from "@legalwork/types/open-commentary";
import type { FetchLike } from "./sync.js";

const ESBIRKA_BASE = "https://e-sbirka.gov.cz";
const SLOVLEX_API_BASE = "https://api-gateway.slov-lex.sk";
const SLOVLEX_STATIC_BASE = "https://static.slov-lex.sk/static";
const CACHE_TTL_MS = 30 * 60 * 1000;

interface EsbirkaMeta {
  nazev?: string;
  uplnaCitace?: string;
  datumUcinnostiZneniOd?: string;
  datumUcinnostiZneniDo?: string;
}

interface EsbirkaFragment {
  eli?: string;
  kodTypuFragmentu?: string;
  xhtml?: string;
}

interface EsbirkaPage {
  pocetStranek?: number;
  seznam?: EsbirkaFragment[];
}

interface CachedLawText {
  expiresAt: number;
  lawTitle: string | null;
  citation: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  sourceUrl: string;
  provisions: Map<string, string>;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#160;/g, " ")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

export function stripHtml(xhtml: string): string {
  return decodeHtmlEntities(
    xhtml
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseLawNumberYear(lawNumber: string | null | undefined): { number: string; year: string } | null {
  if (!lawNumber) return null;
  const match = lawNumber.match(/(\d{1,5})\s*\/\s*(\d{4})/);
  if (!match) return null;
  return { number: match[1], year: match[2] };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function isAmendedAfter(effectiveFrom: string | null, consolidationDate: string | null): boolean | null {
  if (!effectiveFrom || !consolidationDate) return null;
  return effectiveFrom.slice(0, 10) > consolidationDate.slice(0, 10);
}

/** Odstráni celé vnorené `<div class="obsah|citat">...</div>` bloky vrátane ľubovoľne hlbokých detí. */
function stripDivsWithClass(html: string, classNames: readonly string[]): string {
  const classRe = new RegExp(`\\b(?:${classNames.join("|")})\\b`, "i");
  const openTagRe = /<div\b([^>]*)>/gi;
  const tagRe = /<\/?div\b[^>]*>/gi;
  let out = "";
  let cursor = 0;

  while (cursor < html.length) {
    openTagRe.lastIndex = cursor;
    const match = openTagRe.exec(html);
    if (!match) {
      out += html.slice(cursor);
      break;
    }
    const attrs = match[1] ?? "";
    const classAttr = attrs.match(/\bclass\s*=\s*["']([^"']*)["']/i)?.[1] ?? "";
    if (!classRe.test(classAttr)) {
      out += html.slice(cursor, match.index + match[0].length);
      cursor = match.index + match[0].length;
      continue;
    }

    out += html.slice(cursor, match.index);
    let depth = 1;
    tagRe.lastIndex = match.index + match[0].length;
    let endIdx = html.length;
    for (let next = tagRe.exec(html); next; next = tagRe.exec(html)) {
      if (next[0].startsWith("</")) depth--;
      else depth++;
      if (depth === 0) {
        endIdx = next.index + next[0].length;
        break;
      }
    }
    cursor = endIdx;
  }
  return out;
}

/**
 * Odlehčený deterministický parser Slov-Lex `.portal` HTML (stejná struktura divů jako `mcp-slovlex`).
 * Nepotřebuje cheerio, takže nezvětšuje bundle serveru.
 */
export function parseSlovLexPortalProvisions(portalHtml: string): Map<string, string> {
  const result = new Map<string, string>();
  const cleanedHtml = stripDivsWithClass(portalHtml, ["obsah", "citat"]);

  const startRegex = /<div\b[^>]*\bclass="[^"]*\bparagraf\b[^"]*"[^>]*\bid="paragraf-([0-9]+[a-z0-9]*)"[^>]*>/gi;
  const matches = [...cleanedHtml.matchAll(startRegex)];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const id = m[1].toLowerCase();
    const startIdx = m.index ?? 0;
    const nextStart = i + 1 < matches.length ? (matches[i + 1].index ?? cleanedHtml.length) : cleanedHtml.length;
    const block = cleanedHtml.slice(startIdx, Math.min(nextStart, startIdx + 40_000));
    const text = stripHtml(block);
    if (text && !result.has(id)) {
      result.set(id, text);
    }
  }
  return result;
}

export class PrimarySourceVerifier {
  private readonly fetchImpl: FetchLike;
  private readonly cache = new Map<string, CachedLawText>();

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async verifyProvision(options: {
    jurisdiction: CommentaryJurisdiction;
    lawNumber: string | null;
    provisionKey: string;
    provisionLabel: string;
    consolidationDate: string | null;
  }): Promise<PrimaryVerificationResult> {
    const verifiedAt = new Date().toISOString();
    const parsed = parseLawNumberYear(options.lawNumber);
    const normalizedKey = options.provisionKey.replace(/^§\s*/i, "").trim().toLowerCase();

    if (options.jurisdiction === "cz" && parsed) {
      return this.verifyCzEsbirka({
        number: parsed.number,
        year: parsed.year,
        provisionKey: normalizedKey,
        provisionLabel: options.provisionLabel,
        consolidationDate: options.consolidationDate,
        verifiedAt,
      });
    }

    if (options.jurisdiction === "sk" && parsed) {
      return this.verifySkSlovLex({
        number: parsed.number,
        year: parsed.year,
        provisionKey: normalizedKey,
        provisionLabel: options.provisionLabel,
        consolidationDate: options.consolidationDate,
        verifiedAt,
      });
    }

    return {
      status: "unsupported",
      source: "none",
      jurisdiction: options.jurisdiction,
      lawTitle: null,
      citation: options.lawNumber,
      provisionLabel: options.provisionLabel,
      officialText: null,
      effectiveFrom: null,
      effectiveTo: null,
      verifiedAt,
      sourceUrl: null,
      amendedAfterConsolidation: null,
      message: "Přímé ověření v UI je dostupné pro české předpisy (e-Sbírka) a slovenské zákony (Slov-Lex).",
    };
  }

  private async verifyCzEsbirka(options: {
    number: string;
    year: string;
    provisionKey: string;
    provisionLabel: string;
    consolidationDate: string | null;
    verifiedAt: string;
  }): Promise<PrimaryVerificationResult> {
    const today = todayIso();
    const cacheKey = `cz:${options.year}/${options.number}:${today}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const hit = cached.provisions.get(options.provisionKey) ?? null;
      return {
        status: hit ? "verified" : "unavailable",
        source: "esbirka",
        jurisdiction: "cz",
        lawTitle: cached.lawTitle,
        citation: cached.citation,
        provisionLabel: options.provisionLabel,
        officialText: hit,
        effectiveFrom: cached.effectiveFrom,
        effectiveTo: cached.effectiveTo,
        verifiedAt: options.verifiedAt,
        sourceUrl: cached.sourceUrl,
        amendedAfterConsolidation: isAmendedAfter(cached.effectiveFrom, options.consolidationDate),
        message: hit ? null : `Ustanovení ${options.provisionLabel} nebylo ve fragmentu e-Sbírky nalezeno.`,
      };
    }

    const basePath = `/sb/${options.year}/${options.number}`;
    const sourceUrl = `${ESBIRKA_BASE}${basePath}/${today}`;
    try {
      const metaRes = await this.fetchImpl(
        `${ESBIRKA_BASE}/sbr-cache/dokumenty-sbirky/${encodeURIComponent(basePath)}`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
      );
      if (!metaRes.ok) {
        throw new Error(`e-Sbírka metadata HTTP ${metaRes.status}`);
      }
      const meta = (await metaRes.json()) as EsbirkaMeta;
      const versionPath = `${basePath}/${today}`;
      const provisions = await this.loadAllEsbirkaFragments(versionPath);

      const entry: CachedLawText = {
        expiresAt: Date.now() + CACHE_TTL_MS,
        lawTitle: meta.nazev ?? null,
        citation: meta.uplnaCitace ?? `${options.number}/${options.year} Sb.`,
        effectiveFrom: meta.datumUcinnostiZneniOd ?? null,
        effectiveTo: meta.datumUcinnostiZneniDo ?? null,
        sourceUrl,
        provisions,
      };
      this.cache.set(cacheKey, entry);

      const officialText = provisions.get(options.provisionKey) ?? null;
      return {
        status: officialText ? "verified" : "unavailable",
        source: "esbirka",
        jurisdiction: "cz",
        lawTitle: entry.lawTitle,
        citation: entry.citation,
        provisionLabel: options.provisionLabel,
        officialText,
        effectiveFrom: entry.effectiveFrom,
        effectiveTo: entry.effectiveTo,
        verifiedAt: options.verifiedAt,
        sourceUrl,
        amendedAfterConsolidation: isAmendedAfter(entry.effectiveFrom, options.consolidationDate),
        message: officialText ? null : `Ustanovení ${options.provisionLabel} nebylo ve fragmentu e-Sbírky nalezeno.`,
      };
    } catch (error) {
      return {
        status: "unavailable",
        source: "esbirka",
        jurisdiction: "cz",
        lawTitle: null,
        citation: `${options.number}/${options.year} Sb.`,
        provisionLabel: options.provisionLabel,
        officialText: null,
        effectiveFrom: null,
        effectiveTo: null,
        verifiedAt: options.verifiedAt,
        sourceUrl,
        amendedAfterConsolidation: null,
        message: error instanceof Error ? error.message : "Veřejná e-Sbírka je dočasně nedostupná.",
      };
    }
  }

  private async loadAllEsbirkaFragments(versionPath: string): Promise<Map<string, string>> {
    const encoded = encodeURIComponent(versionPath);
    const firstRes = await this.fetchImpl(
      `${ESBIRKA_BASE}/sbr-cache/dokumenty-sbirky/${encoded}/fragmenty?cisloStranky=0`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000) },
    );
    if (!firstRes.ok) throw new Error(`e-Sbírka fragments HTTP ${firstRes.status}`);
    const first = (await firstRes.json()) as EsbirkaPage;
    const totalPages = Math.min(first.pocetStranek ?? 1, 60);
    const allFragments: EsbirkaFragment[] = [...(first.seznam ?? [])];

    // Stahujeme stránky v malých dávkách, aby byla kontrola rychlá a šetrná
    const batchSize = 5;
    for (let start = 1; start < totalPages; start += batchSize) {
      const batch = Array.from({ length: Math.min(batchSize, totalPages - start) }, (_, idx) => start + idx);
      const pages = await Promise.all(
        batch.map(async (pageNo) => {
          const res = await this.fetchImpl(
            `${ESBIRKA_BASE}/sbr-cache/dokumenty-sbirky/${encoded}/fragmenty?cisloStranky=${pageNo}`,
            { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000) },
          );
          if (!res.ok) return [];
          const parsed = (await res.json()) as EsbirkaPage;
          return parsed.seznam ?? [];
        }),
      );
      for (const items of pages) allFragments.push(...items);
    }

    const provisions = new Map<string, string>();
    let activeKey: string | null = null;
    let buffer: string[] = [];

    const flush = () => {
      if (activeKey && buffer.length > 0 && !provisions.has(activeKey)) {
        provisions.set(activeKey, buffer.join("\n").trim());
      }
      buffer = [];
    };

    for (const frag of allFragments) {
      const eli = frag.eli ?? "";
      const parMatch = eli.match(/\/par_([0-9a-z]+)$/i);
      if (frag.kodTypuFragmentu === "Paragraf" || parMatch) {
        flush();
        activeKey = parMatch ? parMatch[1].toLowerCase() : null;
      }
      if (activeKey && frag.xhtml) {
        const text = stripHtml(frag.xhtml);
        if (text) buffer.push(text);
      }
    }
    flush();
    return provisions;
  }

  private async verifySkSlovLex(options: {
    number: string;
    year: string;
    provisionKey: string;
    provisionLabel: string;
    consolidationDate: string | null;
    verifiedAt: string;
  }): Promise<PrimaryVerificationResult> {
    const today = todayIso();
    const baseIri = `/SK/ZZ/${options.year}/${options.number}`;
    const cacheKey = `sk:${baseIri}:${today}`;
    const fallbackUrl = `https://www.slov-lex.sk/ezbierky/pravne-predpisy${baseIri}/vyhlasene_znenie.html`;

    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const hit = cached.provisions.get(options.provisionKey) ?? null;
      return {
        status: hit ? "verified" : "unavailable",
        source: "slovlex",
        jurisdiction: "sk",
        lawTitle: cached.lawTitle,
        citation: cached.citation,
        provisionLabel: options.provisionLabel,
        officialText: hit,
        effectiveFrom: cached.effectiveFrom,
        effectiveTo: cached.effectiveTo,
        verifiedAt: options.verifiedAt,
        sourceUrl: cached.sourceUrl,
        amendedAfterConsolidation: isAmendedAfter(cached.effectiveFrom, options.consolidationDate),
        message: hit ? null : `Ustanovenie ${options.provisionLabel} sa na Slov-Lexe nenašlo.`,
      };
    }

    try {
      const znenieRes = await this.fetchImpl(
        `${SLOVLEX_API_BASE}/vyhladavanie/predpisZbierky/znenie?zodpovedajucaUcinnost=${encodeURIComponent(today)}&predpis=${encodeURIComponent(baseIri)}`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
      );
      if (!znenieRes.ok) throw new Error(`Slov-Lex API HTTP ${znenieRes.status}`);
      const znenie = (await znenieRes.json()) as { docs?: Array<{ iri?: string }> };
      const versionIri = znenie.docs?.[0]?.iri;
      if (!versionIri) throw new Error(`Pre ${baseIri} sa nenašlo účinné znenie k ${today}.`);

      const [metaRes, portalRes] = await Promise.all([
        this.fetchImpl(
          `${SLOVLEX_API_BASE}/vyhladavanie/predpisZbierky/rozsirene?iri=${encodeURIComponent(versionIri)}`,
          { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
        ),
        this.fetchImpl(`${SLOVLEX_STATIC_BASE}${versionIri}.portal`, {
          headers: { Accept: "text/html" },
          signal: AbortSignal.timeout(15_000),
        }),
      ]);

      if (!portalRes.ok) throw new Error(`Slov-Lex static portal HTTP ${portalRes.status}`);
      const portalHtml = await portalRes.text();
      const provisions = parseSlovLexPortalProvisions(portalHtml);

      let lawTitle: string | null = null;
      let citation: string | null = `${options.number}/${options.year}`;
      let effectiveFrom: string | null = null;
      let effectiveTo: string | null = null;
      if (metaRes.ok) {
        const metaData = (await metaRes.json()) as {
          docs?: Array<{ nazov?: string; cislo?: string; ucinnyOd?: string; ucinnyDo?: string }>;
        };
        const doc = metaData.docs?.[0];
        if (doc) {
          lawTitle = doc.nazov ?? null;
          citation = doc.cislo ?? citation;
          effectiveFrom = doc.ucinnyOd ? doc.ucinnyOd.slice(0, 10) : null;
          effectiveTo = doc.ucinnyDo ? doc.ucinnyDo.slice(0, 10) : null;
        }
      }

      const sourceUrl = `${SLOVLEX_STATIC_BASE}${versionIri}.html`;
      this.cache.set(cacheKey, {
        expiresAt: Date.now() + CACHE_TTL_MS,
        lawTitle,
        citation,
        effectiveFrom,
        effectiveTo,
        sourceUrl,
        provisions,
      });

      const officialText = provisions.get(options.provisionKey) ?? null;
      return {
        status: officialText ? "verified" : "unavailable",
        source: "slovlex",
        jurisdiction: "sk",
        lawTitle,
        citation,
        provisionLabel: options.provisionLabel,
        officialText,
        effectiveFrom,
        effectiveTo,
        verifiedAt: options.verifiedAt,
        sourceUrl,
        amendedAfterConsolidation: isAmendedAfter(effectiveFrom, options.consolidationDate),
        message: officialText ? null : `Ustanovenie ${options.provisionLabel} sa na Slov-Lexe nenašlo.`,
      };
    } catch (error) {
      return {
        status: "unavailable",
        source: "slovlex",
        jurisdiction: "sk",
        lawTitle: null,
        citation: `${options.number}/${options.year}`,
        provisionLabel: options.provisionLabel,
        officialText: null,
        effectiveFrom: null,
        effectiveTo: null,
        verifiedAt: options.verifiedAt,
        sourceUrl: fallbackUrl,
        amendedAfterConsolidation: null,
        message: error instanceof Error ? error.message : "Slov-Lex je dočasne nedostupný.",
      };
    }
  }
}
