/**
 * LAWOSS: výpisy priečinkov a súbory pamäte jedného klienta jednou odpoveďou.
 *
 * Prehľad kancelárie skladá appka z výpisov priečinkov a súborov pamäte (`apps/app/src/lawoss/okf/read-model.ts`).
 * Doteraz to bola jedna požiadavka na každý priečinok a súbor: pri 24 klientoch 432 pri každej obnove a 2 018 pri
 * prvom čítaní. Každý výpis navyše založil sledovanie priečinka a z ôsmich miest vytlačil priečinok otvorený v Súboroch
 * (`folder-change-watch.ts`). Snímka nič nesleduje a nič nevykladá: pravidlá, čo je klient, prípad a záznam, ostávajú
 * v appke. Čo v snímke nie je, prečíta appka bežnými trasami `/files/list` a `/files/content`.
 *
 * Hranica je rovnaká ako pri bežných trasách: len skutočné priečinky pod koreňom klienta. Výpis, v ktorom je odkaz
 * (symlink, junction), sa vynechá celý a rozhodne oň bežná trasa; priečinok iného klienta zaregistrovaného vnútri
 * tohto (#264) vypadne. RAM (#367): stropy na priečinky, položky aj bajty, obsah nezmenených súborov sa neposiela.
 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ApiError } from "../errors.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { addRoute, type RequestContext, type Route } from "../routes/registry.js";
import { realpath } from "./canonical-path.js";
import { readWorkspaceText } from "./workspace-text.js";

const MAX_DIRECTORIES = 400;
const MAX_ENTRIES = 2_000;
const MAX_TOTAL_ENTRIES = 20_000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const CONCURRENCY = 8;
/** Do týchto priečinkov prehľad nevstupuje (`SKIP_DIRECTORIES` v read-modeli); `memory` a kanceláriu len vypíše. */
const SKIPPED = new Set(["node_modules", "vendor", "dist", "build", "target", "coverage"]);
const LEAVES = new Set(["memory", "Office", "_kancelaria", ".lawoss"]);
/** Karty, evidencia vstupov, stav a profil; v `memory/` každý záznam. */
const CARDS = new Set(["matter.md", "spis.md", "project.md", "projekt.md", "client.md", "klient.md", "lawoss-title.md", "vstupy.md", "_status.md", "pracovny-profil.md", "okf.config"]);

// Match RESERVED in the OKF read model. Keep metadata in lists, skip generated bodies.
const RESERVED_MEMORY_FILES = new Set(["index.md", "log.md", "INDEX.md"]);

export type MemorySnapshotEntry = { name: string; path: string; kind: "file" | "dir"; size?: number; updatedAt?: number };
export type MemorySnapshot = {
  lists: Record<string, MemorySnapshotEntry[]>;
  files: { path: string; content: string; bytes: number; updatedAt: number }[];
};

const inputSchema = z.object({
  /** Súbory, ktoré appka už má: cesta → veľkosť a čas zmeny. Nezmenený súbor sa neposiela. */
  known: z.record(z.string().max(4096), z.tuple([z.number(), z.number()])).optional(),
});

export async function readMemorySnapshot(root: string, known: Readonly<Record<string, readonly [number, number]>> = {},
  options: { foreign?: (path: string) => Promise<boolean>; signal?: AbortSignal; limits?: { directories?: number; bytes?: number } } = {}): Promise<MemorySnapshot> {
  const canonicalRoot = await realpath(root);
  const maxDirectories = options.limits?.directories ?? MAX_DIRECTORIES, maxBytes = options.limits?.bytes ?? MAX_TOTAL_BYTES;
  const lists: MemorySnapshot["lists"] = {}, files: MemorySnapshot["files"] = [];
  let total = 0, directories = 0, listed = 0;

  const readDirectory = async (path: string): Promise<string[]> => {
    options.signal?.throwIfAborted();
    const absolute = path ? join(canonicalRoot, path) : canonicalRoot;
    // Medzičasom vymenený za odkaz, nečitateľný alebo zmazaný: rozhodne bežná trasa.
    if (await realpath(absolute).catch(() => null) !== absolute) return [];
    const dirents = await readdir(absolute, { withFileTypes: true }).catch(() => null);
    if (!dirents || dirents.length > MAX_ENTRIES || listed + dirents.length > MAX_TOTAL_ENTRIES || dirents.some((entry) => entry.isSymbolicLink())) return [];
    listed += dirents.length;
    const entries = (await Promise.all(dirents.map(async (dirent): Promise<MemorySnapshotEntry | null> => {
      const entryPath = path ? `${path}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) return await options.foreign?.(join(absolute, dirent.name)) ? null : { name: dirent.name, path: entryPath, kind: "dir" };
      if (!dirent.isFile()) return null;
      const info = await stat(join(absolute, dirent.name)).catch(() => null);
      return info?.isFile() ? { name: dirent.name, path: entryPath, kind: "file", size: info.size, updatedAt: info.mtimeMs } : null;
    }))).filter((entry): entry is MemorySnapshotEntry => entry !== null);
    entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    lists[path] = entries;

    const name = path.slice(path.lastIndexOf("/") + 1);
    for (const entry of entries) {
      if (entry.kind !== "file" || !(name === "memory" ? entry.name.endsWith(".md") : CARDS.has(entry.name.toLowerCase()))) continue;
      if (name === "memory" && RESERVED_MEMORY_FILES.has(entry.name)) continue;
      const size = entry.size ?? 0, have = known[entry.path];
      if (have && have[0] === size && have[1] === entry.updatedAt) continue;
      if (size > MAX_FILE_BYTES || total + size > maxBytes) continue;
      total += size;
      const content = await readWorkspaceText(join(absolute, entry.name)).catch(() => null);
      if (content !== null) files.push({ path: entry.path, content, bytes: size, updatedAt: entry.updatedAt ?? 0 });
    }
    if (name === "memory" || name === ".lawoss") return [];
    return entries.filter((entry) => entry.kind === "dir" && (LEAVES.has(name) ? entry.name === "memory"
      : LEAVES.has(entry.name) || (!entry.name.startsWith(".") && !SKIPPED.has(entry.name)))).map((entry) => entry.path);
  };

  // Do šírky: pri strope ostanú v snímke vrchné úrovne (klient, prípady, pamäť), nie hlboké podklady.
  for (let level = [""]; level.length && directories < maxDirectories;) {
    const batch = level.slice(0, maxDirectories - directories);
    directories += batch.length;
    const next: string[][] = new Array<string[]>(batch.length);
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batch.length) }, async () => {
      while (index < batch.length) { const at = index++; next[at] = await readDirectory(batch[at] ?? ""); }
    }));
    level = next.flat();
  }
  return { lists, files };
}

export function registerMemorySnapshotRoute(routes: Route[], deps: {
  config: ServerConfig;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  nestedClients: { inside: (root: string, path: string) => Promise<boolean> };
  readBody: (request: Request, limit: number) => Promise<Record<string, unknown>>;
  jsonResponse: (data: unknown) => Response;
}): void {
  addRoute(routes, "POST", "/workspace/:id/lawoss/memory/snapshot", "client", async (ctx: RequestContext) => {
    // Prezerajúci má skryté konfiguračné súbory (`viewerProtectedPaths`); číta bežnými trasami, ktoré to strážia.
    if (ctx.actor?.type !== "host" && (ctx.actor?.scope ?? "viewer") === "viewer") throw new ApiError(403, "forbidden", "Read the files one by one.");
    const workspace = await deps.resolveWorkspace(deps.config, ctx.params.id ?? "");
    const parsed = inputSchema.safeParse(await deps.readBody(ctx.request, MAX_FILE_BYTES));
    if (!parsed.success) throw new ApiError(400, "invalid_payload", "Send known as path: [size, updatedAt].");
    return deps.jsonResponse(await readMemorySnapshot(workspace.path, parsed.data.known, {
      foreign: (path) => deps.nestedClients.inside(workspace.path, path), signal: ctx.request.signal,
    }));
  });
}
