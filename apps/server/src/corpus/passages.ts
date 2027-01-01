import { setImmediate } from "node:timers/promises";
import { matchesSearch, searchExcerpt, searchTerms, type SearchSourceReference } from "../search-schema.js";
import type { CorpusText } from "./extract.js";
import { splitReviewEvidence, type EvidencePage } from "../reviews/chunks.js";

function reference(path: string, hash: string, page: EvidencePage, query: string): SearchSourceReference {
  const quote = searchExcerpt(page.text, query).replace(/^…|…$/g, "");
  const terms = searchTerms(query);
  const regions = page.regions?.filter(region => terms.some(term => region.text.normalize("NFC").toLowerCase().includes(term))).flatMap(region => region.box ? [region.box] : []);
  return { path, hash, page: page.page, source: page.source ?? "native", quote, ...(regions?.length ? { regions } : {}) };
}

/** Search overlapping passages without losing contributing pages or OCR regions.
 * Keep surrounding text on both sides of a page/chunk boundary. */
export async function documentMatches(source: CorpusText, path: string, query: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!source.text.trim() || !matchesSearch(source.text, query)) return { sources: [], sourcesLimited: false };
  const allChunks = splitReviewEvidence(source.pages, 4000, 1000);
  const chunks = [];
  // Yield after at most 16 windows (64k characters) in either pass.
  for (const chunk of allChunks) {
    if (chunk.index && chunk.index % 16 === 0) { await setImmediate(); signal.throwIfAborted(); }
    if (matchesSearch(chunk.pages.map(page => page.text).join("\n"), query)) chunks.push(chunk);
  }
  const terms = searchTerms(query);
  const unique = new Map<string, SearchSourceReference>();
  let sourcesLimited = false, visited = 0;
  // Widely separated terms still identify a document, without pretending that
  // they form one clause. Include each contributing passage explicitly.
  for (const chunk of chunks.length ? chunks : allChunks) {
    for (const page of chunk.pages) {
      if (++visited % 16 === 0) { await setImmediate(); signal.throwIfAborted(); }
      if (!page.text.trim()) continue;
      if (!chunks.length && !terms.some(term => page.text.normalize("NFC").toLowerCase().includes(term))) continue;
      const ref = { ...reference(path, source.hash, page, query), preparationPath: source.preparationPath };
      const key = JSON.stringify([ref.page, ref.source, ref.quote]);
      if (unique.size < 12 || unique.has(key)) unique.set(key, ref);
      else sourcesLimited = true;
    }
  }
  return { sources: [...unique.values()], sourcesLimited };
}
