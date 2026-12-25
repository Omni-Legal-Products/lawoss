/**
 * LAWOSS: veřejný offline-first rejstřík držitelů datových schránek (OVM + PFO) z otevřených dat DIA / datovka.gov.cz.
 * Vyhledávání v něm se nepřihlašuje do uživatelovy datové schránky a nedoručuje žádné zprávy.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { oauthVaultPath } from "../../file-storage/oauth/vault.js";
import type { ServerConfig } from "../../types.js";
import { parseDataBoxId } from "./isds-runtime.js";

export const OVM_DIRECTORY_URL = "https://www.datovka.gov.cz/sds/datafile?format=xml&service=seznam_ds_ovm_gov";
export const PFO_DIRECTORY_URL = "https://www.datovka.gov.cz/sds/datafile?format=xml&service=seznam_ds_pfo_gov";

const DIRECTORY_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;

export type DirectoryEntry = {
  id: string;
  name: string;
  ic: string | null;
  type: "OVM" | "PFO";
  address: string | null;
  publicAuthority: boolean;
  /** Interní doplňkový text (např. občanské jméno vedle obchodního názvu PFO) pro lepší vyhledání. */
  personName?: string;
};

type IndexedEntry = DirectoryEntry & {
  foldedName: string;
  foldedHaystack: string;
};

export type DirectorySearchResult = {
  boxes: Omit<DirectoryEntry, "personName">[];
  updatedAt: number | null;
  stale: boolean;
  source: "cache" | "fresh" | "unavailable";
};

export type PublicDataBoxDirectory = {
  search(query: string, limit?: number): Promise<DirectorySearchResult>;
};

export type DirectoryFetcher = (url: string, signal: AbortSignal) => Promise<string>;

function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

function unescapeXml(value: string): string {
  if (!value.includes("&")) return value;
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&(lt|gt|amp|quot|apos);/g, (_, entity: string) => (
      entity === "lt" ? "<" : entity === "gt" ? ">" : entity === "amp" ? "&" : entity === "quot" ? '"' : "'"
    ));
}

function tagValue(block: string, tag: string): string {
  const open = `<${tag}>`;
  const start = block.indexOf(open);
  if (start === -1) return "";
  const contentStart = start + open.length;
  const end = block.indexOf(`</${tag}>`, contentStart);
  if (end === -1) return "";
  return unescapeXml(block.slice(contentStart, end)).trim();
}

/** Lineární parser XML otevřených dat `seznam_ds_*_gov` bez alokace obřího DOM stromu. */
export function parsePublicDirectoryXml(xml: string, fallbackType: "OVM" | "PFO"): DirectoryEntry[] {
  const entries: DirectoryEntry[] = [];
  let cursor = 0;
  while (true) {
    const start = xml.indexOf("<box>", cursor);
    if (start === -1) break;
    const end = xml.indexOf("</box>", start + 5);
    if (end === -1) break;
    const block = xml.slice(start + 5, end);
    cursor = end + 6;

    const id = parseDataBoxId(tagValue(block, "id"));
    if (!id) continue;

    const rawType = tagValue(block, "type").toUpperCase();
    const type: "OVM" | "PFO" = rawType === "OVM" ? "OVM" : rawType === "PFO" ? "PFO" : fallbackType;
    const ovmFlag = tagValue(block, "ovm").toLowerCase();
    const publicAuthority = ovmFlag === "true" || ovmFlag === "1" || type === "OVM";

    const tradeName = tagValue(block, "tradeName");
    const first = tagValue(block, "firstName");
    const last = tagValue(block, "lastName");
    const person = [first, last].filter(Boolean).join(" ");
    const name = tradeName || person || id;

    const ic = tagValue(block, "ico") || null;
    const street = tagValue(block, "street");
    const cp = tagValue(block, "cp");
    const co = tagValue(block, "co");
    const ce = tagValue(block, "ce");
    const city = tagValue(block, "city");
    const zip = tagValue(block, "zip");
    const fullAddress = tagValue(block, "fullAddress");
    const house = [cp, co].filter(Boolean).join("/") || ce;
    const streetPart = [street, house].filter(Boolean).join(" ");
    const cityPart = [zip, city].filter(Boolean).join(" ");
    const address = [streetPart, cityPart].filter(Boolean).join(", ") || fullAddress || null;

    entries.push({
      id,
      name,
      ic,
      type,
      address,
      publicAuthority,
      ...(person && tradeName && fold(person) !== fold(tradeName) ? { personName: person } : {}),
    });
  }
  return entries;
}

function indexEntry(entry: DirectoryEntry): IndexedEntry {
  return {
    ...entry,
    foldedName: fold(entry.name),
    foldedHaystack: fold([entry.id, entry.name, entry.personName, entry.ic, entry.address].filter(Boolean).join(" ")),
  };
}

function publicBox(entry: IndexedEntry): Omit<DirectoryEntry, "personName"> {
  return {
    id: entry.id,
    name: entry.name,
    ic: entry.ic,
    type: entry.type,
    address: entry.address,
    publicAuthority: entry.publicAuthority,
  };
}

const defaultFetcher: DirectoryFetcher = async (url, signal) => {
  const response = await fetch(url, {
    headers: { Accept: "application/xml, text/xml" },
    signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response.text();
};

export function directoryCachePath(config: Pick<ServerConfig, "configPath">): string {
  return join(dirname(oauthVaultPath(config)), "datove-schranky-directory.json.gz");
}

type PersistedDirectory = {
  version: 1;
  updatedAt: number;
  entries: DirectoryEntry[];
};

export function createPublicDirectory(
  config: ServerConfig,
  options: { fetcher?: DirectoryFetcher; now?: () => number; ttlMs?: number } = {},
): PublicDataBoxDirectory {
  const fetcher = options.fetcher ?? defaultFetcher;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? DIRECTORY_TTL_MS;
  const cachePath = directoryCachePath(config);

  let memoryEntries: IndexedEntry[] | null = null;
  let updatedAt: number | null = null;
  let loadedFromDisk = false;
  let diskLoadPromise: Promise<void> | null = null;
  let inflightRefresh: Promise<boolean> | null = null;

  const loadFromDisk = async (): Promise<void> => {
    if (loadedFromDisk) return;
    if (diskLoadPromise) return diskLoadPromise;
    diskLoadPromise = (async () => {
      try {
        const raw = gunzipSync(await readFile(cachePath)).toString("utf8");
        const parsed = JSON.parse(raw) as Partial<PersistedDirectory>;
        if (parsed.version === 1 && typeof parsed.updatedAt === "number" && Array.isArray(parsed.entries)) {
          memoryEntries = parsed.entries.map(indexEntry);
          updatedAt = parsed.updatedAt;
        }
      } catch {
        // Neexistující nebo poškozená cache se obnoví ze sítě.
      } finally {
        loadedFromDisk = true;
        diskLoadPromise = null;
      }
    })();
    return diskLoadPromise;
  };

  const persist = async (timestamp: number, entries: DirectoryEntry[]): Promise<void> => {
    const tmp = `${cachePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(cachePath), { recursive: true, mode: 0o700 });
      const payload: PersistedDirectory = { version: 1, updatedAt: timestamp, entries };
      await writeFile(tmp, gzipSync(JSON.stringify(payload)), { mode: 0o600 });
      await rename(tmp, cachePath);
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined);
    }
  };

  const refresh = async (): Promise<boolean> => {
    if (inflightRefresh) return inflightRefresh;
    inflightRefresh = (async () => {
      const [ovmResult, pfoResult] = await Promise.allSettled([
        fetcher(OVM_DIRECTORY_URL, AbortSignal.timeout(FETCH_TIMEOUT_MS)),
        fetcher(PFO_DIRECTORY_URL, AbortSignal.timeout(FETCH_TIMEOUT_MS)),
      ]);
      const combined = new Map<string, DirectoryEntry>();
      if (ovmResult.status === "fulfilled") {
        for (const item of parsePublicDirectoryXml(ovmResult.value, "OVM")) combined.set(item.id, item);
      }
      if (pfoResult.status === "fulfilled") {
        for (const item of parsePublicDirectoryXml(pfoResult.value, "PFO")) {
          if (!combined.has(item.id)) combined.set(item.id, item);
        }
      }
      if (combined.size === 0) return false;
      const entries = [...combined.values()];
      const stamp = now();
      memoryEntries = entries.map(indexEntry);
      updatedAt = stamp;
      loadedFromDisk = true;
      await persist(stamp, entries).catch(() => undefined);
      return true;
    })().finally(() => {
      inflightRefresh = null;
    });
    return inflightRefresh;
  };

  return {
    async search(rawQuery, limit = 15) {
      await loadFromDisk();
      const query = fold(rawQuery);
      if (query.length < 2) {
        return { boxes: [], updatedAt, stale: false, source: memoryEntries ? "cache" : "unavailable" };
      }

      let source: DirectorySearchResult["source"] = "cache";
      const isStale = updatedAt === null || now() - updatedAt >= ttlMs;

      if (memoryEntries === null) {
        const ok = await refresh();
        if (!ok || memoryEntries === null) {
          return { boxes: [], updatedAt: null, stale: true, source: "unavailable" };
        }
        source = "fresh";
      } else if (isStale) {
        void refresh();
      }

      const tokens = query.split(/\s+/).filter(Boolean);
      const exactId = /^[a-z0-9]{7}$/.test(query);
      const exactIc = /^\d{1,8}$/.test(query);
      const scored: Array<{ score: number; entry: IndexedEntry }> = [];

      for (const entry of memoryEntries) {
        if (exactId && entry.id === query) {
          scored.push({ score: 1000, entry });
          continue;
        }
        if (exactIc && entry.ic === query) {
          scored.push({ score: 950, entry });
          continue;
        }
        if (!tokens.every((token) => entry.foldedHaystack.includes(token))) continue;
        let score = 150;
        if (entry.foldedName.startsWith(query)) score = 500;
        else if (tokens.every((token) => entry.foldedName.includes(token))) score = 300;
        if (entry.publicAuthority) score += 20;
        scored.push({ score, entry });
      }

      scored.sort((a, b) => (b.score - a.score) || a.entry.name.localeCompare(b.entry.name, "cs"));
      return {
        boxes: scored.slice(0, limit).map((item) => publicBox(item.entry)),
        updatedAt,
        stale: source === "fresh" ? false : isStale,
        source,
      };
    },
  };
}
