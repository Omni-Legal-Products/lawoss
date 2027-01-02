/**
 * LAWOSS (návrh č. 97, 100): hľadanie citátu v texte zákona alebo zmluvy.
 *
 * Porovnanie prehliada len to, čo nemení znenie: medzery, úvodzovky, druh pomlčky, veľkosť písmen, čísla odsekov,
 * písmená na začiatku riadku a značky poznámok pod čiarou. Slovo, ktoré v zákone nie je, chýba alebo je iné, znamená, že citát nesedí.
 */
export type QuoteRange = { start: number; end: number };

/** Kratší citát by sa našiel takmer v každom paragrafe a nič by nepotvrdil. */
export const MIN_QUOTE_CHARS = 12;

type Folded = { text: string; at: number[] };

// „(1)“, „12)“, „12a)“: číslo odseku a odkaz na poznámku pod čiarou.
const NUMBER_MARKS = /(?<!\d)\(?\d{1,3}[a-z]?\s?\)/g;
// „a)“, „ab)“, „1.“ na začiatku riadku: bod výpočtu, nie odkaz „podľa písm. a)“ vo vete.
const LIST_MARKS = /^\s*(?:[a-z]{1,2}\)|\d{1,3}[a-z]?\.)(?=\s)/gm;

function fold(value: string, listMarks = false): Folded {
  const skip = new Set<number>();
  for (const match of [...value.matchAll(NUMBER_MARKS), ...(listMarks ? value.matchAll(LIST_MARKS) : [])]) {
    for (let index = match.index; index < match.index + match[0].length; index++) skip.add(index);
  }
  let text = "";
  const at: number[] = [];
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (skip.has(index) || /[\s\u00ad\u200b"'„“”‚‘’«»]/.test(char)) continue;
    const lower = char.toLowerCase();
    text += /[‐-―−]/.test(char) ? "-" : lower.length === 1 ? lower : char;
    at.push(index);
  }
  return { text, at };
}

const isWord = (char: string | undefined): boolean => char !== undefined && /[\p{L}\p{N}]/u.test(char);

export const quoteLength = (quote: string): number => fold(quote).text.length;

/** Text jedného odseku: od „(2)“ na začiatku riadku po ďalšie číslo odseku. */
function subsection(official: string, number: string): QuoteRange | null {
  const heads = [...official.matchAll(/^[ \t]*\((\d{1,3}[a-z]?)\)/gm)];
  const index = heads.findIndex((head) => head[1] === number);
  return index < 0 ? null : { start: heads[index].index, end: heads[index + 1]?.index ?? official.length };
}

/** Veta sa môže v paragrafe opakovať, preto sa najprv hľadá v citovaných odsekoch a až potom v celom texte. */
export function findQuoteIn(official: string, quote: string, subsections: readonly string[]): QuoteRange[] | null {
  for (const number of subsections) {
    const part = subsection(official, number);
    const ranges = part && findQuote(official.slice(part.start, part.end), quote);
    if (ranges) return ranges.map((range) => ({ start: range.start + part.start, end: range.end + part.start }));
  }
  return findQuote(official, quote);
}

/** Úseky úradného textu, ktoré citát tvoria; `null`, keď v ňom citát nie je. Vynechaný text sa píše ako „…“ alebo „[…]“. */
export function findQuote(official: string, quote: string): QuoteRange[] | null {
  const parts = quote.normalize("NFC").split(/[[(]\s*(?:…|\.{3})\s*[\])]|…|\.{3}/)
    .map((part) => fold(part).text.replace(/^[.,;:]+|[.,;:]+$/g, ""))
    .filter(Boolean);
  if (!parts.length) return null;
  // Citát môže ísť cez výpočet s písmenami aj bez nich: „jestliže má a) více věřitelů“ aj „jestliže má více věřitelů“.
  return locate(official, fold(official), parts) ?? locate(official, fold(official, true), parts);
}

function locate(official: string, source: Folded, parts: string[]): QuoteRange[] | null {
  const ranges: QuoteRange[] = [];
  let from = 0;
  for (const part of parts) {
    let found = -1;
    for (let hit = source.text.indexOf(part, from); hit >= 0; hit = source.text.indexOf(part, hit + 1)) {
      const start = source.at[hit];
      const end = source.at[hit + part.length - 1];
      // „má nárok“ sa nesmie nájsť v „nemá nárok“.
      if (isWord(part[0]) && isWord(official[start - 1])) continue;
      if (isWord(part.at(-1)) && isWord(official[end + 1])) continue;
      found = hit;
      ranges.push({ start, end: end + 1 });
      break;
    }
    if (found < 0) return null;
    from = found + part.length;
  }
  return ranges;
}
