import type { ContentSearchResult } from "@legalwork/types/search";

export type CaseChoiceBase = {
  key: string;
  workspaceId: string;
  matterPath: string;
  clientLabel: string;
  label: string;
  matterRef: string | null;
  isRoot: boolean;
};

export type CaseFulltextHit = {
  fileName: string;
  filePath: string;
  excerpt: string;
};

const MAX_HITS_PER_CASE = 2;

export function foldSearchText(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** Filters case/client choices locally across client name, case title, case ref and path, diacritic-insensitively. */
export function filterChoicesLocally<T extends CaseChoiceBase>(choices: readonly T[], query: string): T[] {
  const folded = foldSearchText(query);
  if (!folded) return [...choices];
  const terms = folded.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...choices];
  return choices.filter((choice) => {
    const haystack = foldSearchText([choice.clientLabel, choice.label, choice.matterRef ?? "", choice.matterPath].join(" "));
    return terms.every((term) => haystack.includes(term));
  });
}

/** The case a reply or forward starts with; empty without a certain match, so the lawyer always chooses it. */
export function initialCaseKey(choices: readonly CaseChoiceBase[], workspaceId: string | undefined, matterPath: string): string {
  if (workspaceId === undefined && !matterPath) return "";
  const matches = choices.filter((choice) =>
    choice.matterPath === matterPath && (workspaceId === undefined || choice.workspaceId === workspaceId),
  );
  return matches.length === 1 ? matches[0]?.key ?? "" : "";
}

/**
 * Maps fulltext file search hits (`ContentSearchResult` with `kind === "files"`) back to the most specific
 * case choice (or client root folder fallback) within the same workspace.
 */
export function mapFileHitsToChoices<T extends CaseChoiceBase>(
  hits: readonly ContentSearchResult[],
  choices: readonly T[],
): Map<string, CaseFulltextHit[]> {
  const byWorkspace = new Map<string, T[]>();
  for (const choice of choices) {
    const list = byWorkspace.get(choice.workspaceId);
    if (list) list.push(choice);
    else byWorkspace.set(choice.workspaceId, [choice]);
  }

  const mapped = new Map<string, CaseFulltextHit[]>();
  for (const hit of hits) {
    if (hit.kind !== "files" || !hit.path) continue;
    const normalizedPath = hit.path.replace(/^\/+/, "");
    if (!normalizedPath) continue;
    const wsChoices = byWorkspace.get(hit.workspaceId);
    if (!wsChoices || wsChoices.length === 0) continue;

    let bestMatter: T | null = null;
    let fallbackRoot: T | null = null;
    for (const choice of wsChoices) {
      if (choice.isRoot && choice.matterPath === "") {
        fallbackRoot = choice;
        continue;
      }
      if (!choice.matterPath) continue;
      if (normalizedPath === choice.matterPath || normalizedPath.startsWith(`${choice.matterPath}/`)) {
        if (!bestMatter || choice.matterPath.length > bestMatter.matterPath.length) {
          bestMatter = choice;
        }
      }
    }

    const target = bestMatter ?? fallbackRoot;
    if (!target) continue;

    const list = mapped.get(target.key) ?? [];
    if (list.length >= MAX_HITS_PER_CASE || list.some((entry) => entry.filePath === normalizedPath)) continue;
    list.push({
      fileName: hit.title || normalizedPath.split("/").pop() || normalizedPath,
      filePath: normalizedPath,
      excerpt: hit.excerpt || normalizedPath,
    });
    mapped.set(target.key, list);
  }
  return mapped;
}

/** Keeps fulltext document hits strictly within the given matter folder (`""` = client root), skipping hidden paths & duplicates. */
export function filterCaseSearchResults(
  items: readonly ContentSearchResult[],
  matterPath: string,
): ContentSearchResult[] {
  const seen = new Set<string>();
  const out: ContentSearchResult[] = [];
  for (const item of items) {
    if (item.kind !== "files" || !item.path) continue;
    const rel = item.path.replace(/^\/+/, "");
    if (!rel || /(^|\/)\./.test(rel) || rel.split("/").includes("..")) continue;
    if (matterPath && rel !== matterPath && !rel.startsWith(`${matterPath}/`)) continue;
    if (seen.has(rel)) continue;
    seen.add(rel);
    out.push({ ...item, path: rel });
  }
  return out;
}
