import type { ContentSearchKind, ContentSearchResult } from "@legalwork/types/search";

/** Keep rank order across kinds, even when one kind fills its quota early. */
export function visibleSearchResults(items: readonly ContentSearchResult[], filter: "all" | ContentSearchKind): ContentSearchResult[] {
  const limit = filter === "all" ? 20 : 60;
  const counts = new Map<ContentSearchKind, number>();
  return items.filter(({ kind }) => {
    const count = counts.get(kind) ?? 0;
    if (count >= limit) return false;
    counts.set(kind, count + 1);
    return true;
  });
}
