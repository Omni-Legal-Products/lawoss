/**
 * LAWOSS (návrh č. 97): hľadanie citátu v úradnom texte.
 *
 * Porovnanie prehliada len to, čo nemení znenie: medzery, úvodzovky, druh pomlčky, veľkosť písmen, čísla odsekov
 * a značky poznámok pod čiarou. Slovo, ktoré v zákone nie je, chýba alebo je iné, znamená, že citát nesedí.
 */
export type QuoteRange = { start: number; end: number };

/** Kratší citát by sa našiel takmer v každom paragrafe a nič by nepotvrdil. */
export const MIN_QUOTE_CHARS = 12;

type Folded = { text: string; at: number[] };

function fold(value: string): Folded {
  const skip = new Set<number>();
  // „(1)“, „12)“, „12a)“: číslo odseku a odkaz na poznámku pod čiarou.
  for (const match of value.matchAll(/(?<!\d)\(?\d{1,3}[a-z]?\s?\)/g)) {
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

/** Úseky úradného textu, ktoré citát tvoria; `null`, keď v ňom citát nie je. Vynechaný text sa píše ako „…“ alebo „[…]“. */
export function findQuote(official: string, quote: string): QuoteRange[] | null {
  const parts = quote.normalize("NFC").split(/[[(]\s*(?:…|\.{3})\s*[\])]|…|\.{3}/)
    .map((part) => fold(part).text.replace(/^[.,;:]+|[.,;:]+$/g, ""))
    .filter(Boolean);
  if (!parts.length) return null;
  const source = fold(official);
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
