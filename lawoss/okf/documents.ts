/**
 * Odkaz záznamu na dokument (`sources[].resource`) → súbor v rozsahu prehľadu a strana PDF.
 * Strana je v odkaze ako `zmluva.pdf#page=4` (RFC 8118; rozumie jej aj Obsidian a prehliadač). Čistá logika, na disk nesiaha.
 */
import { scopeLevels, type MatterInput } from "./read.ts";

const PAGE = /#page=(\d{1,5})$/i;
const within = (dir: string, path: string): boolean => dir === "" || path === dir || path.startsWith(`${dir}/`);

/** Strana z odkazu; bez zapísanej strany (alebo pri nule) nič, nikdy odhad. */
export function resourcePage(resource: string | undefined): number | undefined {
  return Number(PAGE.exec(resource ?? "")?.[1]) || undefined;
}

/**
 * `../01_Podklady/x.pdf` voči `memory/` záznamu → cesta v rozsahu prehľadu. Výsledok musí ležať
 * v niektorom z `roots` (priečinok prípadu, jeho klienta; „“ len pri prípade v koreni); inak nič — dokument iného klienta sa neotvorí.
 */
export function resolveDocument(recordFile: string | undefined, resource: string | undefined, roots: readonly string[]): string | undefined {
  const target = resource?.replace(PAGE, "");
  if (!recordFile || !target || /^[a-z]+:/i.test(target) || target.startsWith("/") || target.includes("\\")) return undefined;
  const parts = recordFile.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { if (!parts.length) return undefined; parts.pop(); } else parts.push(part);
  }
  const path = parts.join("/");
  return path && roots.some((root) => within(root, path)) ? path : undefined;
}

/** Dokument a strana, ak sú v odkaze; pripravené na rozbalenie do položky prehľadu. */
export function documentLink(recordFile: string | undefined, resource: string | undefined, roots: readonly string[]): { document?: string; page?: number } {
  const document = resolveDocument(recordFile, resource, roots);
  const page = resourcePage(resource);
  return document ? { document, ...(page ? { page } : {}) } : {};
}

/**
 * Priečinky, do ktorých smie viesť odkaz na dokument: prípad a jeho klient. Prípad otvorený priamo ako koreň (path „“):
 * celý pracovný priestor je prípad. Inak „“ (koreň nad klientom) koreňom nie je.
 */
export function documentRoots(input: Pick<MatterInput, "path" | "scopePaths">): string[] {
  return input.path === "" ? [""]
    : [input.path, ...scopeLevels(input.scopePaths ?? []).filter((s) => s.level === "client").map((s) => s.path)].filter((p) => p !== "");
}
