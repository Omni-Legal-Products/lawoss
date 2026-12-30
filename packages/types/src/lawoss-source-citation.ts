import { z } from "zod";

/**
 * LAWOSS (návrh č. 97, fáza 1): citácia predpisu v odpovedi ako odkaz `lawoss-zdroj:`.
 *
 *   [§ 77 Zákonníka práce](lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30 "doslovný citát")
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
export type SourceCitation = { target: SourceCitationTarget; label: string; quote: string | null };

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

export const sourceCitationKey = (target: SourceCitationTarget): string =>
  `${target.jurisdiction}/${target.number}/${target.year}/${target.provision}@${target.date ?? ""}`;

const SCHEME = "lawoss-zdroj:";
/** Celý odkaz aj s nadpisom. Nadpis je doslovný citát a môže obsahovať zátvorky aj vnorené úvodzovky. */
const LINK = /\[([^\]\n]+)\]\(<?(lawoss-zdroj:[^\s)>]+)>?(?:[ \t]+(?:"([^\n]*?)"|'([^\n]*?)'))?[ \t]*\)/gi;
const WHOLE_LINK = new RegExp(`^${LINK.source}`, "i");

const quoteOf = (double: string | undefined, single: string | undefined): string =>
  (double ?? single ?? "").replace(/\\(["'\\])/g, "$1").trim();

export function sourceCitations(text: string): SourceCitation[] {
  return [...text.matchAll(LINK)].flatMap((match) => {
    const target = parseSourceCitation(match[2]);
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
export function withoutSourceLinks(text: string, officialUrl?: (target: SourceCitationTarget) => string | null | undefined): string {
  if (!/lawoss-zdroj:/i.test(text)) return text;
  return text
    .replace(LINK, (_all, label: string, href: string) => {
      const target = parseSourceCitation(href);
      const url = target ? officialUrl?.(target) : null;
      return url ? `[${label}](${url})` : label;
    })
    .replace(/<?lawoss-zdroj:[^\s)>]*>?/gi, "");
}

/** Odpoveď servera na `GET /lawoss/commentary/official-text`. Výpadok nikdy nie je „nenašlo sa“. */
export const OfficialTextResultSchema = z.object({
  status: z.enum(["found", "law_not_found", "provision_not_found", "unavailable"]),
  source: z.enum(["esbirka", "slovlex"]),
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
