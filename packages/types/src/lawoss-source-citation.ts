import { z } from "zod";

/**
 * LAWOSS (návrh č. 97, fázy 1 a 2): citácia predpisu alebo slovenského rozhodnutia v odpovedi ako odkaz `lawoss-zdroj:`.
 *
 *   [§ 77 Zákonníka práce](lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30 "doslovný citát")
 *   [99CdoPr/3/2026, bod 22](lawoss-zdroj://sk/rozhodnutie/ECLI:SK:NSSR:2026:9900000001.1?bod=22 "doslovný citát")
 *
 * Model píše len cieľ a citát. Úradný text aj jeho adresu si appka zistí sama.
 */
export type SourceCitationTarget = {
  jurisdiction: "sk" | "cz";
  number: string;
  year: string;
  /** Číslo paragrafu bez „§“, malými písmenami: `77`, `5a`. */
  provision: string;
  /** Deň, ku ktorému sa má čítať znenie (RRRR-MM-DD); bez neho dnešok. */
  date: string | null;
};
export type DecisionCitationTarget = {
  jurisdiction: "sk";
  /** ECLI alebo spisová značka bez medzier: `ECLI:SK:NSSR:2026:9900000001.1`, `99CdoPr/3/2026`. */
  reference: string;
  /** Číslo bodu odôvodnenia. */
  point: string | null;
};
export type CitedTarget = SourceCitationTarget | DecisionCitationTarget;
export type SourceCitation = { target: CitedTarget; label: string; quote: string | null };

const HREF = /^lawoss-zdroj:\/{0,2}(sk|cz|cs)\/predpis\/(\d{1,4})\/(\d{1,4})\/([^/?#\s]+)\/?(?:\?([^#\s]*))?(?:#.*)?$/i;
const YEAR = /^(?:18|19|20)\d{2}$/;

export function isIsoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

/** `null` = nie je to platná citácia. Neplatný dátum sa neopravuje na dnešok, taká citácia nie je platná. */
export function parseSourceCitation(href: string): SourceCitationTarget | null {
  const match = HREF.exec(href.trim());
  if (!match) return null;
  // Slov-Lex aj e-Sbírka píšu rok prvý, advokát číslo prvé; model to občas zamení.
  const [number, year] = YEAR.test(match[3]) ? [match[2], match[3]] : YEAR.test(match[2]) ? [match[3], match[2]] : [null, null];
  if (!number || !year) return null;
  let raw: string;
  try { raw = decodeURIComponent(match[4]); } catch { return null; }
  const provision = raw.toLowerCase().replace(/^(?:§|par(?:agraf)?[-_.]?)\s*/, "");
  if (!/^\d{1,4}[a-z]{0,3}$/.test(provision)) return null;
  const date = new URLSearchParams(match[5] ?? "").get("k");
  if (date && !isIsoDay(date)) return null;
  return { jurisdiction: match[1].toLowerCase() === "sk" ? "sk" : "cz", number: String(Number(number)), year, provision, date: date || null };
}

const SUBSECTION = /(?<!\p{L})ods(?:t?\.?|ek\p{L}*|tav\p{L}*)\s*(\d{1,3}[a-z]?(?:\s*(?:,|a|i|až|alebo|nebo|[-–])\s*\d{1,3}[a-z]?(?![\p{L}\p{N}]))*)/giu;

/** Čísla odsekov z názvu citácie: „§ 61 ods. 1 a 2 Zákonníka práce“ → `1`, `2`. Adresa odkazu nesie len paragraf. */
export function citedSubsections(label: string, provision: string): string[] {
  const own = new RegExp(`§\\s*${provision}(?![\\p{L}\\p{N}])[^§]*`, "iu").exec(label)?.[0] ?? label;
  return [...own.matchAll(SUBSECTION)].flatMap((match) => {
    const range = /^(\d+)\s*(?:až|[-–])\s*(\d+)$/i.exec(match[1]);
    const count = range ? Number(range[2]) - Number(range[1]) + 1 : 0;
    return range && count > 0 && count <= 50
      ? Array.from({ length: count }, (_, index) => String(Number(range[1]) + index))
      : match[1].toLowerCase().match(/\d+[a-z]?/g) ?? [];
  });
}

const DECISION_HREF = /^lawoss-zdroj:\/{0,2}sk\/rozhodnutie\/([^?#\s]+?)\/?(?:\?([^#\s]*))?(?:#.*)?$/i;
const DECISION_REFERENCE = /^(?:ECLI:SK:[A-Z][A-Z0-9]{1,11}:\d{4}:[0-9A-Z.]{1,40}|(?:(?:[IVX]{1,5}|PL)\.?ÚS|Rvp|(?:[A-Z]{1,2}\d{0,2}-)?\d{1,3}\p{L}{1,8}\/?)\d{1,6}\/(?:19|20)\d{2}(?:-\d{1,6})?)$/iu;

export const isDecisionTarget = (target: CitedTarget): target is DecisionCitationTarget => "reference" in target;

/** Odkaz na slovenské rozhodnutie. `null` = nie je to platná citácia rozhodnutia. */
export function parseDecisionCitation(href: string): DecisionCitationTarget | null {
  const match = DECISION_HREF.exec(href.trim());
  if (!match) return null;
  let raw: string;
  try { raw = decodeURIComponent(match[1]); } catch { return null; }
  const compact = raw.normalize("NFC").replace(/\s+/g, "");
  if (!DECISION_REFERENCE.test(compact)) return null;
  const point = /^(\d{1,4})\.?$/.exec(new URLSearchParams(match[2] ?? "").get("bod") ?? "")?.[1] ?? null;
  return { jurisdiction: "sk", reference: compact.replace(/^ecli:sk:/i, "ECLI:SK:"), point };
}

export const parseCitation = (href: string): CitedTarget | null => parseSourceCitation(href) ?? parseDecisionCitation(href);

export const sourceCitationKey = (target: CitedTarget): string => isDecisionTarget(target)
  ? `${target.jurisdiction}/rozhodnutie/${target.reference.toLowerCase()}`
  : `${target.jurisdiction}/${target.number}/${target.year}/${target.provision}@${target.date ?? ""}`;

const SCHEME = "lawoss-zdroj:";
/** Celý odkaz aj s nadpisom. Nadpis je doslovný citát a môže obsahovať zátvorky aj vnorené úvodzovky. */
const LINK = /\[([^\]\n]+)\]\(<?(lawoss-zdroj:[^\s)>]+)>?(?:[ \t]+(?:"([^\n]*?)"|'([^\n]*?)'))?[ \t]*\)/gi;
const WHOLE_LINK = new RegExp(`^${LINK.source}`, "i");

const quoteOf = (double: string | undefined, single: string | undefined): string =>
  (double ?? single ?? "").replace(/\\(["'\\])/g, "$1").trim();

export function sourceCitations(text: string): SourceCitation[] {
  return [...text.matchAll(LINK)].flatMap((match) => {
    const target = parseCitation(match[2]);
    return target ? [{ target, label: match[1].trim(), quote: quoteOf(match[3], match[4]) || null }] : [];
  });
}

/** Rozpísaný odkaz na konci prenášanej odpovede ukáže len svoj názov, nie adresu a kus citátu. */
function hideUnfinishedLink(text: string): string {
  const open = text.lastIndexOf("](");
  if (open < 0) return text;
  const tail = text.slice(open + 2).replace(/^</, "").toLowerCase();
  if (tail.includes("\n") || !(tail.startsWith(SCHEME) || SCHEME.startsWith(tail))) return text;
  const start = text.lastIndexOf("[", open);
  if (start < 0 || WHOLE_LINK.test(text.slice(start))) return text;
  return text.slice(0, start) + text.slice(start + 1, open);
}

/** Markdown na vykreslenie: vnorené úvodzovky v citáte nerozbijú odkaz. */
export function prepareSourceCitations(text: string, streaming: boolean): string {
  const prepared = text.replace(LINK, (_all, label: string, href: string, double?: string, single?: string) => {
    const quote = quoteOf(double, single).replace(/["\\]/g, "\\$&");
    return `[${label}](${href}${quote ? ` "${quote}"` : ""})`;
  });
  return streaming ? hideUnfinishedLink(prepared) : prepared;
}

/**
 * Text mimo appky (schránka, súbor): vlastná schéma von nejde. Odkaz sa zmení na úradnú adresu, ak ju appka
 * naozaj zistila, inak ostane len názov citácie.
 */
export function withoutSourceLinks(text: string, officialUrl?: (target: CitedTarget) => string | null | undefined): string {
  if (!/lawoss-zdroj:/i.test(text)) return text;
  return text
    .replace(LINK, (_all, label: string, href: string) => {
      const target = parseCitation(href);
      const url = target ? officialUrl?.(target) : null;
      return url ? `[${label}](${url})` : label;
    })
    .replace(/<?lawoss-zdroj:[^\s)>]*>?/gi, "");
}

/**
 * Odpoveď servera na `GET /lawoss/commentary/official-text` a `/decision-text`. Výpadok nikdy nie je „nenašlo sa“.
 * Pri rozhodnutí je `lawTitle` súd, `citation` spisová značka a `date` deň vydania (prázdny, keď ho register neuviedol).
 */
export const OfficialTextResultSchema = z.object({
  status: z.enum(["found", "law_not_found", "provision_not_found", "decision_not_found", "ambiguous", "plugin_missing", "unavailable"]),
  source: z.enum(["esbirka", "slovlex", "judikaty"]),
  lawTitle: z.string().nullable(),
  citation: z.string(),
  text: z.string().nullable(),
  /** Deň, ku ktorému sa znenie čítalo. */
  date: z.string(),
  effectiveFrom: z.string().nullable(),
  effectiveTo: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  checkedAt: z.string(),
});
export type OfficialTextResult = z.infer<typeof OfficialTextResultSchema>;
