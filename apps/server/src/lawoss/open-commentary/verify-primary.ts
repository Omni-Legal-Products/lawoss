import type { CommentaryJurisdiction, PrimaryVerificationResult } from "@legalwork/types/open-commentary";
import type { OfficialTextResult } from "@legalwork/types/lawoss-source-citation";
import type { FetchLike } from "./sync.js";

const ESBIRKA_BASE = "https://e-sbirka.gov.cz";
const SLOVLEX_API_BASE = "https://api-gateway.slov-lex.sk";
const SLOVLEX_STATIC_BASE = "https://static.slov-lex.sk/static";
const CACHE_TTL_MS = 30 * 60 * 1000;
/** Najviac 8 predpisov a 32 MB textu (UTF-16) naraz: RAM rozpočet appky (#367). */
const CACHE_MAX_LAWS = 8;
const CACHE_MAX_CHARS = 16 * 1024 * 1024;
/** Väčší predpis sa neskráti potichu: z neúplného textu by „nenašlo sa“ nebola pravda. */
const ESBIRKA_MAX_PAGES = 60;

interface EsbirkaMeta {
  nazev?: string;
  uplnaCitace?: string;
  datumUcinnostiZneniOd?: string;
  datumUcinnostiZneniDo?: string;
}

interface EsbirkaFragment {
  eli?: string;
  staleUrl?: string;
  kodTypuFragmentu?: string;
  xhtml?: string;
}

interface EsbirkaPage {
  pocetStranek?: number;
  seznam?: EsbirkaFragment[];
}

interface LawText {
  source: "esbirka" | "slovlex";
  lawTitle: string | null;
  citation: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  sourceUrl: string;
  provisions: Map<string, string>;
  /** Presná adresa ustanovenia, ak ju zdroj uvádza. */
  anchors: Map<string, string>;
}

interface CachedLawText {
  expiresAt: number;
  chars: number;
  law: LawText;
}

/** Zdroj odpovedal, že taký predpis (alebo jeho znenie k danému dňu) nemá. Výpadok je iná chyba. */
class LawNotFoundError extends Error {}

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
      // Zalomenie v zdrojovom HTML nie je koniec odseku.
      .replace(/\s+/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .replace(/ +([,.;:)])/g, "$1")
    .replace(/\( +/g, "(")
    // Slov-Lex má číslo odseku a písmeno v samostatnom bloku pred textom.
    .replace(/^(\(\d+[a-z]?\)|[a-z]{1,2}\)|\d+[a-z]?\.)\n/gm, "$1 ")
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

/** Koniec `<div>`, ktorého obsah začína na `from`; bez uzatváracej značky koniec textu. */
function divEnd(html: string, from: number): number {
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = from;
  let depth = 1;
  for (let next = tagRe.exec(html); next; next = tagRe.exec(html)) {
    depth += next[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return next.index + next[0].length;
  }
  return html.length;
}

/** Odstráni celé vnorené `<div class="obsah|citat">...</div>` bloky vrátane ľubovoľne hlbokých detí. */
function stripDivsWithClass(html: string, classNames: readonly string[]): string {
  const classRe = new RegExp(`\\b(?:${classNames.join("|")})\\b`, "i");
  const openTagRe = /<div\b([^>]*)>/gi;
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
    cursor = divEnd(html, match.index + match[0].length);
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

  for (const match of matches) {
    const id = match[1].toLowerCase();
    // Len samotný § bez nadpisu ďalšej časti; skrátený text by dal falošné „text nesedí“.
    const text = stripHtml(cleanedHtml.slice(match.index, divEnd(cleanedHtml, match.index + match[0].length)));
    if (text && !result.has(id)) {
      result.set(id, text);
    }
  }
  return result;
}

export class PrimarySourceVerifier {
  private readonly fetchImpl: FetchLike;
  private readonly cache = new Map<string, CachedLawText>();
  private readonly pending = new Map<string, Promise<LawText>>();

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
    const provisionKey = options.provisionKey.replace(/^§\s*/i, "").trim().toLowerCase();
    const { jurisdiction, provisionLabel } = options;
    const base = { jurisdiction, provisionLabel, verifiedAt };

    if ((jurisdiction !== "cz" && jurisdiction !== "sk") || !parsed) {
      return {
        ...base,
        status: "unsupported",
        source: "none",
        lawTitle: null,
        citation: options.lawNumber,
        officialText: null,
        effectiveFrom: null,
        effectiveTo: null,
        sourceUrl: null,
        amendedAfterConsolidation: null,
        message: "Přímé ověření v UI je dostupné pro české předpisy (e-Sbírka) a slovenské zákony (Slov-Lex).",
      };
    }

    const today = todayIso();
    try {
      const law = await this.loadLaw(jurisdiction, parsed.number, parsed.year, today);
      const officialText = law.provisions.get(provisionKey) ?? null;
      return {
        ...base,
        status: officialText ? "verified" : "unavailable",
        source: law.source,
        lawTitle: law.lawTitle,
        citation: law.citation,
        officialText,
        effectiveFrom: law.effectiveFrom,
        effectiveTo: law.effectiveTo,
        sourceUrl: law.sourceUrl,
        amendedAfterConsolidation: isAmendedAfter(law.effectiveFrom, options.consolidationDate),
        message: officialText
          ? null
          : jurisdiction === "cz"
            ? `Ustanovení ${provisionLabel} nebylo ve fragmentu e-Sbírky nalezeno.`
            : `Ustanovenie ${provisionLabel} sa na Slov-Lexe nenašlo.`,
      };
    } catch (error) {
      return {
        ...base,
        status: "unavailable",
        source: jurisdiction === "cz" ? "esbirka" : "slovlex",
        lawTitle: null,
        citation: jurisdiction === "cz" ? `${parsed.number}/${parsed.year} Sb.` : `${parsed.number}/${parsed.year}`,
        officialText: null,
        effectiveFrom: null,
        effectiveTo: null,
        sourceUrl: publicLawUrl(jurisdiction, parsed.number, parsed.year, today),
        amendedAfterConsolidation: null,
        message: error instanceof Error ? error.message : jurisdiction === "cz" ? "Veřejná e-Sbírka je dočasně nedostupná." : "Slov-Lex je dočasne nedostupný.",
      };
    }
  }

  /** Úradný text ustanovenia k danému dňu pre citáciu v odpovedi (návrh č. 97). */
  async officialText(target: { jurisdiction: "sk" | "cz"; number: string; year: string; provision: string; date?: string | null }): Promise<OfficialTextResult> {
    const { jurisdiction, number, year, provision } = target;
    const date = target.date ?? todayIso();
    const base = {
      source: jurisdiction === "cz" ? "esbirka" : "slovlex",
      citation: `${number}/${year} ${jurisdiction === "cz" ? "Sb." : Number(year) < 1993 ? "Zb." : "Z. z."}`,
      date,
      lawTitle: null,
      text: null,
      effectiveFrom: null,
      effectiveTo: null,
      checkedAt: new Date().toISOString(),
    } as const;
    try {
      const law = await this.loadLaw(jurisdiction, number, year, date);
      const text = law.provisions.get(provision) ?? null;
      return {
        ...base,
        status: text ? "found" : "provision_not_found",
        lawTitle: law.lawTitle,
        citation: law.citation,
        text,
        effectiveFrom: law.effectiveFrom,
        effectiveTo: law.effectiveTo,
        sourceUrl: (text && law.anchors.get(provision)) || law.sourceUrl,
      };
    } catch (error) {
      return error instanceof LawNotFoundError
        ? { ...base, status: "law_not_found", sourceUrl: null }
        : { ...base, status: "unavailable", sourceUrl: publicLawUrl(jurisdiction, number, year, date) };
    }
  }

  /** Jeden predpis v jednom znení. Súbežné citácie toho istého predpisu zdieľajú jedno stiahnutie. */
  private async loadLaw(jurisdiction: "sk" | "cz", number: string, year: string, date: string): Promise<LawText> {
    const key = `${jurisdiction}:${year}/${number}:${date}`;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached.law;
    }
    this.cache.delete(key);
    const running = this.pending.get(key);
    if (running) return running;
    const load = (jurisdiction === "cz" ? this.loadEsbirka(number, year, date) : this.loadSlovLex(number, year, date))
      .then((law) => {
        // Zmenená stránka zdroja nie je dôkaz, že paragraf neexistuje.
        if (law.provisions.size === 0) throw new Error(`V texte predpisu ${number}/${year} sa nepodarilo rozpoznať paragrafy.`);
        this.remember(key, law);
        return law;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, load);
    return load;
  }

  private remember(key: string, law: LawText): void {
    let chars = 0;
    for (const text of law.provisions.values()) chars += text.length;
    this.cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, chars, law });
    let total = 0;
    for (const entry of this.cache.values()) total += entry.chars;
    for (const [oldest, entry] of this.cache) {
      if (this.cache.size <= CACHE_MAX_LAWS && total <= CACHE_MAX_CHARS) break;
      this.cache.delete(oldest);
      total -= entry.chars;
    }
  }

  private async loadEsbirka(number: string, year: string, date: string): Promise<LawText> {
    const versionPath = `/sb/${year}/${number}/${date}`;
    const metaRes = await this.fetchImpl(
      `${ESBIRKA_BASE}/sbr-cache/dokumenty-sbirky/${encodeURIComponent(versionPath)}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
    );
    if (metaRes.status === 404 && (await metaRes.text()).includes("DOKUMENT_NENALEZEN")) {
      throw new LawNotFoundError(`Předpis ${number}/${year} Sb. e-Sbírka k ${date} nemá.`);
    }
    if (!metaRes.ok) throw new Error(`e-Sbírka metadata HTTP ${metaRes.status}`);
    const meta = (await metaRes.json()) as EsbirkaMeta;
    return {
      source: "esbirka",
      lawTitle: meta.nazev ?? null,
      citation: meta.uplnaCitace ?? `${number}/${year} Sb.`,
      effectiveFrom: meta.datumUcinnostiZneniOd ?? null,
      effectiveTo: meta.datumUcinnostiZneniDo ?? null,
      sourceUrl: `${ESBIRKA_BASE}${versionPath}`,
      ...(await this.loadAllEsbirkaFragments(versionPath)),
    };
  }

  private async loadAllEsbirkaFragments(versionPath: string): Promise<Pick<LawText, "provisions" | "anchors">> {
    const encoded = encodeURIComponent(versionPath);
    const loadPage = async (pageNo: number): Promise<EsbirkaPage> => {
      const res = await this.fetchImpl(
        `${ESBIRKA_BASE}/sbr-cache/dokumenty-sbirky/${encoded}/fragmenty?cisloStranky=${pageNo}`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000) },
      );
      // Chýbajúca stránka by z existujúceho paragrafu spravila nenájdený.
      if (!res.ok) throw new Error(`e-Sbírka fragments HTTP ${res.status}`);
      return (await res.json()) as EsbirkaPage;
    };

    const provisions = new Map<string, string>();
    const anchors = new Map<string, string>();
    let activeKey: string | null = null;
    let activeEli = "";
    let buffer: string[] = [];
    const flush = () => {
      if (activeKey && buffer.length > 0 && !provisions.has(activeKey)) provisions.set(activeKey, buffer.join("\n").trim());
      buffer = [];
    };
    const add = (fragments: EsbirkaFragment[] | undefined) => {
      for (const frag of fragments ?? []) {
        const eli = frag.eli ?? "";
        const parMatch = eli.match(/\/par_([0-9a-z]+)$/i);
        if (frag.kodTypuFragmentu === "Paragraf" || parMatch) {
          flush();
          activeKey = parMatch ? parMatch[1].toLowerCase() : null;
          activeEli = eli;
          if (activeKey && frag.staleUrl && !anchors.has(activeKey)) anchors.set(activeKey, `${ESBIRKA_BASE}${frag.staleUrl}`);
        } else if (activeKey && !eli.startsWith(`${activeEli}/`)) {
          // Nadpis ďalšieho dielu alebo príloha už k paragrafu nepatrí.
          flush();
          activeKey = null;
        }
        if (activeKey && frag.xhtml) {
          const text = stripHtml(frag.xhtml);
          if (text) buffer.push(text);
        }
      }
    };

    const first = await loadPage(0);
    const totalPages = first.pocetStranek ?? 1;
    if (totalPages > ESBIRKA_MAX_PAGES) throw new Error(`Předpis je pro kontrolu příliš rozsáhlý (${totalPages} stránek).`);
    add(first.seznam);
    // Stahujeme stránky v malých dávkách, aby byla kontrola rychlá a šetrná
    const batchSize = 5;
    for (let start = 1; start < totalPages; start += batchSize) {
      const batch = Array.from({ length: Math.min(batchSize, totalPages - start) }, (_, idx) => start + idx);
      for (const page of await Promise.all(batch.map(loadPage))) add(page.seznam);
    }
    flush();
    return { provisions, anchors };
  }

  private async loadSlovLex(number: string, year: string, date: string): Promise<LawText> {
    const baseIri = `/SK/ZZ/${year}/${number}`;
    const znenieRes = await this.fetchImpl(
      `${SLOVLEX_API_BASE}/vyhladavanie/predpisZbierky/znenie?zodpovedajucaUcinnost=${encodeURIComponent(date)}&predpis=${encodeURIComponent(baseIri)}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
    );
    if (!znenieRes.ok) throw new Error(`Slov-Lex API HTTP ${znenieRes.status}`);
    const znenie = (await znenieRes.json()) as { docs?: Array<{ iri?: string }> };
    if (!Array.isArray(znenie.docs)) throw new Error("Slov-Lex vrátil neznámu odpoveď.");
    const versionIri = znenie.docs[0]?.iri;
    if (!versionIri) throw new LawNotFoundError(`Pre ${baseIri} sa nenašlo účinné znenie k ${date}.`);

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
    const provisions = parseSlovLexPortalProvisions(await portalRes.text());
    const meta = metaRes.ok
      ? ((await metaRes.json()) as { docs?: Array<{ nazov?: string; cislo?: string; ucinnyOd?: string; ucinnyDo?: string }> }).docs?.[0]
      : undefined;
    const sourceUrl = `${SLOVLEX_STATIC_BASE}${versionIri}.html`;
    return {
      source: "slovlex",
      lawTitle: meta?.nazov ?? null,
      citation: meta?.cislo ?? `${number}/${year}`,
      effectiveFrom: meta?.ucinnyOd ? meta.ucinnyOd.slice(0, 10) : null,
      effectiveTo: meta?.ucinnyDo ? meta.ucinnyDo.slice(0, 10) : null,
      sourceUrl,
      provisions,
      anchors: new Map([...provisions.keys()].map((key) => [key, `${sourceUrl}#paragraf-${key}`])),
    };
  }
}

function publicLawUrl(jurisdiction: "sk" | "cz", number: string, year: string, date: string): string {
  return jurisdiction === "cz"
    ? `${ESBIRKA_BASE}/sb/${year}/${number}/${date}`
    : `https://www.slov-lex.sk/ezbierky/pravne-predpisy/SK/ZZ/${year}/${number}/vyhlasene_znenie.html`;
}
