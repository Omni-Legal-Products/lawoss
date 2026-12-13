/**
 * Stránka „Pamäť“ (nápad #68, rozhodnutie MČ 11. 12. 2026): čo LAWOSS o praxi vie a z čoho vychádza.
 * Čistá projekcia prehľadu, ktorý už prečítal `readScopeMemory` (`OkfReadResult.inputs`): žiadne ďalšie čítanie,
 * nič nezapisuje. Záznam patrí kancelárii, klientovi alebo prípadu podľa súboru, z ktorého je; ten istý súbor
 * zdieľaný viacerými prípadmi (kancelária, klient) sa započíta raz. Lehoty, úlohy a stav veci sem nepatria
 * (Dnes, Lehoty a úlohy, Prípad); prípady sú tu len ako vrstva pamäte.
 */
import type { OkfRecord } from "../../../../../lawoss/okf-pamat/src/record.ts";
import { isOfficeFile, recordKey, scopeLevels } from "../../../../../lawoss/okf/read";
import type { OkfReadResult } from "../okf/read-model";

export type MemoryLayer = "office" | "client" | "matter";
/** Skupiny pamäte kancelárie: pravidlá a poučenia (L1), pramene (L3) a pramene, ktoré sa nesmú citovať. */
export type OfficeGroup = "rules" | "lessons" | "sources" | "banned" | "other";
export type Verified = "human" | "machine" | "proposal" | "none";

export type MemoryItem = {
  key: string;
  id: string;
  type: string;
  layer: MemoryLayer;
  title: string;
  truth: string;
  status: string;
  updated: string;
  history: readonly { date: string; text: string }[];
  verified: Verified;
  verifiedBy?: string;
  verifiedAt?: string;
  /** Klient (pri vrstve klienta) alebo prípad (pri vrstve prípadu). */
  owner?: { path: string; title: string };
  file?: string;
};

export type MemoryEvent = { date: string; text: string; item: MemoryItem };
export type MemoryClient = { path: string; title: string; records: number; matterRecords: number; matters: number; updated: string };

export type MemoryModel = {
  office: Record<OfficeGroup, MemoryItem[]>;
  officeCount: number;
  clients: MemoryClient[];
  clientCount: number;
  matterCount: number;
  layers: Record<MemoryLayer, { records: number; updated: string }>;
  verification: Record<Verified, number>;
  /** Zmeny z histórie záznamov po dňoch (`RRRR-MM-DD` → počet), všetky vrstvy. */
  activity: Map<string, number>;
  /** Posledné zápisy naprieč vrstvami, najnovšie prvé. */
  events: MemoryEvent[];
  total: number;
};

const EVENTS = 10;
const DAY = /^\d{4}-\d{2}-\d{2}/;
const day = (value: string | undefined): string | undefined => DAY.exec(value ?? "")?.[0];
const base = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
const under = (file: string | undefined, dir: string): boolean => Boolean(file && dir && file.startsWith(`${dir.replace(/[\\/]+$/, "")}/`));
const RETIRED = new Set(["superseded", "void", "banned", "deprecated"]);
const newer = (a: string, b: string): string => (a > b ? a : b);

export const officeGroup = (item: Pick<MemoryItem, "type" | "status">): OfficeGroup =>
  item.status === "banned" ? "banned" : item.type === "rule" ? "rules" : item.type === "lesson" ? "lessons" : item.type === "authority" ? "sources" : "other";

function verification(record: OkfRecord): Pick<MemoryItem, "verified" | "verifiedBy" | "verifiedAt"> {
  const latest = [...(record.verified ?? [])].sort((a, b) => (a.at < b.at ? 1 : -1));
  const human = latest.find((v) => v.type === "human");
  if (human) return { verified: "human", verifiedBy: human.by, verifiedAt: day(human.at) };
  if (record.extra && "generated" in record.extra) return { verified: "proposal" };
  if (latest[0]) return { verified: "machine", verifiedBy: latest[0].by, verifiedAt: day(latest[0].at) };
  return { verified: "none" };
}

export function buildMemoryModel(data: Pick<OkfReadResult, "inputs">): MemoryModel {
  const items = new Map<string, MemoryItem>();
  const matters = new Set<string>();
  const clientInfo = new Map<string, { title: string; matters: Set<string> }>();
  for (const input of data.inputs) {
    const matterTitle = input.cardFrontmatter?.title?.trim() || base(input.path);
    const clientDir = scopeLevels(input.scopePaths ?? []).find((s) => s.level === "client")?.path;
    if (clientDir) {
      const info = clientInfo.get(clientDir) ?? { title: input.clientTitle?.trim() || base(clientDir), matters: new Set<string>() };
      info.matters.add(input.path);
      clientInfo.set(clientDir, info);
    }
    for (const record of input.records) {
      const file = input.recordFiles?.[record.id];
      const layer: MemoryLayer = isOfficeFile(file) ? "office" : clientDir && under(file, clientDir) && !under(file, input.path) ? "client" : "matter";
      if (layer === "matter") matters.add(input.path);
      const key = layer === "matter" ? recordKey(input.path, { id: record.id, file }) : file ?? `${layer}\u0000${record.id}`;
      if (items.has(key)) continue;
      const owner = layer === "client" && clientDir ? { path: clientDir, title: clientInfo.get(clientDir)?.title ?? base(clientDir) }
        : layer === "matter" ? { path: input.path, title: matterTitle } : undefined;
      items.set(key, {
        key, id: record.id, type: record.type, layer, title: record.title?.trim() || record.id, truth: record.truth.trim(),
        status: record.status, updated: day(record.updated) ?? record.updated,
        history: [...record.timeline].map((e) => ({ date: day(e.date) ?? e.date, text: e.text })).sort((a, b) => (a.date < b.date ? 1 : -1)),
        ...verification(record), ...(owner ? { owner } : {}), ...(file ? { file } : {}),
      });
    }
  }
  const all = [...items.values()];
  const office: Record<OfficeGroup, MemoryItem[]> = { rules: [], lessons: [], sources: [], banned: [], other: [] };
  for (const item of all.filter((i) => i.layer === "office").sort((a, b) => (a.updated < b.updated ? 1 : -1))) office[officeGroup(item)].push(item);
  const layers: MemoryModel["layers"] = { office: { records: 0, updated: "" }, client: { records: 0, updated: "" }, matter: { records: 0, updated: "" } };
  const verified: Record<Verified, number> = { human: 0, machine: 0, proposal: 0, none: 0 };
  const activity = new Map<string, number>();
  const events: MemoryEvent[] = [];
  for (const item of all) {
    layers[item.layer].records++;
    layers[item.layer].updated = newer(layers[item.layer].updated, item.updated);
    if (!RETIRED.has(item.status)) verified[item.verified]++;
    for (const entry of item.history) {
      if (!DAY.test(entry.date)) continue;
      activity.set(entry.date, (activity.get(entry.date) ?? 0) + 1);
      events.push({ date: entry.date, text: entry.text, item });
    }
  }
  events.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const clients: MemoryClient[] = [...clientInfo.entries()].map(([path, info]) => {
    const own = all.filter((i) => i.layer === "client" && i.owner?.path === path);
    const inMatters = all.filter((i) => i.layer === "matter" && i.owner && info.matters.has(i.owner.path));
    return { path, title: info.title, records: own.length, matterRecords: inMatters.length, matters: info.matters.size,
      updated: [...own, ...inMatters].reduce((max, i) => newer(max, i.updated), "") };
  }).sort((a, b) => b.records + b.matterRecords - (a.records + a.matterRecords) || a.title.localeCompare(b.title));
  return {
    office, officeCount: layers.office.records, clients, clientCount: clients.length, matterCount: matters.size, layers,
    verification: verified, activity, events: events.slice(0, EVENTS), total: all.length,
  };
}
