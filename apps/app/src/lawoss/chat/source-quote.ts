/** LAWOSS (návrh č. 97): porovnanie citátu je spoločné pre okno aj nástroje servera. */
/** Číslo bodu na začiatku odseku. PDF ho občas rozdelí („2 2.“); berie sa posledný výskyt, lebo výrok máva vlastné číslovanie. */
export function findPoint(text: string, point: string): { start: number; end: number } | null {
  const number = new RegExp(`^[ \\t]*(${[...point].join("[ \\t]?")}[ \\t]?\\.)(?=\\s+["„]?\\p{Lu})`, "gmu");
  const match = [...text.matchAll(number)].at(-1);
  if (!match) return null;
  const start = match.index + match[0].length - match[1].length;
  return { start, end: start + match[1].length };
}

export { MIN_QUOTE_CHARS, findQuote, findQuoteIn, quoteLength, type QuoteRange } from "@legalwork/types/lawoss-quote";
