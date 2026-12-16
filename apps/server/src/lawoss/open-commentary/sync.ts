import type { CommentaryCatalogItem, CommentaryCatalogResponse, CommentaryLawDetail } from "@legalwork/types/open-commentary";
import type { CatalogUpsertItem, OpenCommentaryDb } from "./db.js";
import { parseLawRepository } from "./parser.js";
import { extractMarkdownFromTarGz } from "./tar.js";

const ALLOWED_HOSTS = new Set(["open-commentary.com", "codeload.github.com"]);
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const REPO_NAME_RE = /^[A-Za-z0-9._-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function assertSafeUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || !ALLOWED_HOSTS.has(url.hostname) || url.username || url.password) {
    throw new Error(`Blocked untrusted Open Commentary URL: ${url.origin}`);
  }
  return url;
}

interface RemoteIndexPayload {
  repos?: Array<{
    name?: unknown;
    jurisdiction?: unknown;
    lawNumber?: unknown;
    title?: unknown;
    shortCode?: unknown;
    description?: unknown;
    url?: unknown;
    default_branch?: unknown;
    updated_at?: unknown;
  }>;
}

export class OpenCommentarySync {
  private readonly db: OpenCommentaryDb;
  private readonly fetchImpl: FetchLike;
  private catalogRefreshInFlight: Promise<void> | null = null;
  private readonly lawSyncInFlight = new Map<string, Promise<CommentaryLawDetail | null>>();

  constructor(db: OpenCommentaryDb, fetchImpl: FetchLike = fetch) {
    this.db = db;
    this.fetchImpl = fetchImpl;
  }

  async refreshCatalogIfStale(force = false): Promise<void> {
    const lastSyncedRaw = await this.db.getMeta("catalog_synced_at");
    const lastSyncedMs = lastSyncedRaw ? Date.parse(lastSyncedRaw) : 0;
    const isFresh = Number.isFinite(lastSyncedMs) && Date.now() - lastSyncedMs < CATALOG_TTL_MS;
    if (!force && isFresh) return;

    if (this.catalogRefreshInFlight) {
      if (force) await this.catalogRefreshInFlight;
      return;
    }

    this.catalogRefreshInFlight = (async () => {
      const etag = force ? null : await this.db.getMeta("catalog_etag");
      const headers: Record<string, string> = {
        Accept: "application/json",
        "User-Agent": "LAWOSS-OpenCommentary",
      };
      if (etag) headers["If-None-Match"] = etag;

      const endpoints = [
        "https://open-commentary.com/api/repos-index.json",
        "https://open-commentary.com/api/repos.json",
      ];

      for (const endpoint of endpoints) {
        try {
          const url = assertSafeUrl(endpoint);
          const response = await this.fetchImpl(url.toString(), {
            headers,
            signal: AbortSignal.timeout(12_000),
          });
          if (response.status === 304) {
            await this.db.setMeta("catalog_synced_at", new Date().toISOString());
            return;
          }
          if (!response.ok) continue;

          const data = (await response.json()) as RemoteIndexPayload;
          if (!Array.isArray(data.repos)) continue;

          const items: CatalogUpsertItem[] = [];
          for (const raw of data.repos) {
            if (typeof raw.name !== "string" || !REPO_NAME_RE.test(raw.name)) continue;
            items.push({
              repo: raw.name,
              jurisdiction: typeof raw.jurisdiction === "string" ? raw.jurisdiction : undefined,
              lawNumber: typeof raw.lawNumber === "string" ? raw.lawNumber : null,
              title: typeof raw.title === "string" ? raw.title : null,
              shortCode: typeof raw.shortCode === "string" ? raw.shortCode : null,
              description: typeof raw.description === "string" ? raw.description : null,
              url: typeof raw.url === "string" ? raw.url : undefined,
              defaultBranch:
                typeof raw.default_branch === "string" && BRANCH_RE.test(raw.default_branch)
                  ? raw.default_branch
                  : "main",
              updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : new Date().toISOString(),
            });
          }

          const changes = await this.db.upsertCatalog(items);
          // Prvé stiahnutie zoznamu po inštalácii nie sú novinky, len doplnenie zabudovaného katalógu.
          if (lastSyncedRaw) await this.db.recordNews(changes);
          const nextEtag = response.headers.get("etag");
          if (nextEtag) await this.db.setMeta("catalog_etag", nextEtag);
          await this.db.setMeta("catalog_synced_at", new Date().toISOString());
          return;
        } catch {
          // Zkusíme další endpoint nebo ponecháme stávající SQLite/bootstrap katalog.
        }
      }
    })().finally(() => {
      this.catalogRefreshInFlight = null;
    });

    if (force) await this.catalogRefreshInFlight;
  }

  async getCatalog(options: {
    jurisdiction?: string;
    q?: string;
    syncedOnly?: boolean;
    pinnedOnly?: boolean;
    limit?: number;
  } = {}): Promise<CommentaryCatalogResponse> {
    // Non-blocking SWR: UI dostane lokální SQLite katalog do < 2 ms; aktualizace na pozadí.
    void this.refreshCatalogIfStale(false).catch(() => undefined);
    return this.db.queryCatalog(options);
  }

  async syncLaw(repo: string, force = false): Promise<CommentaryLawDetail | null> {
    if (!REPO_NAME_RE.test(repo)) {
      throw new Error(`Invalid commentary repository name: ${repo}`);
    }
    const existing = await this.db.getCatalogEntry(repo);
    if (!existing) return null;
    // Bez ustanovení (napr. SK komentár zaindexovaný pred opravou parsera `###`) sa zákon stiahne znova.
    if (!force && existing.syncState === "indexed" && existing.chapterCount > 0 && existing.provisionCount > 0) {
      return this.db.getLawDetail(repo);
    }

    const inFlight = this.lawSyncInFlight.get(repo);
    if (inFlight) return inFlight;

    const promise = (async () => {
      await this.db.setSyncState(repo, "syncing");
      try {
        const archive = await this.downloadTarball(existing);
        const files = extractMarkdownFromTarGz(archive);
        const parsed = parseLawRepository(repo, existing.defaultBranch, files, existing.description);
        await this.db.replaceLawContent(repo, parsed, archive.byteLength);
        return this.db.getLawDetail(repo);
      } catch (error) {
        await this.db.setSyncState(repo, existing.chapterCount > 0 ? "stale" : "remote");
        throw error;
      } finally {
        this.lawSyncInFlight.delete(repo);
      }
    })();

    this.lawSyncInFlight.set(repo, promise);
    return promise;
  }

  private async downloadTarball(item: CommentaryCatalogItem): Promise<Uint8Array> {
    const branch = BRANCH_RE.test(item.defaultBranch) ? item.defaultBranch : "main";
    const tarUrl = assertSafeUrl(
      `https://codeload.github.com/LexaurinTheDog/${encodeURIComponent(item.repo)}/tar.gz/refs/heads/${branch}`,
    );
    const response = await this.fetchImpl(tarUrl.toString(), {
      headers: { "User-Agent": "LAWOSS-OpenCommentary" },
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) {
      // Některé starší větve mohou potřebovat krátký tvar `/tar.gz/<branch>`
      const fallbackUrl = assertSafeUrl(
        `https://codeload.github.com/LexaurinTheDog/${encodeURIComponent(item.repo)}/tar.gz/${branch}`,
      );
      const retry = await this.fetchImpl(fallbackUrl.toString(), {
        headers: { "User-Agent": "LAWOSS-OpenCommentary" },
        signal: AbortSignal.timeout(45_000),
      });
      if (!retry.ok) {
        throw new Error(`Failed to download commentary archive (${retry.status}) for ${item.repo}.`);
      }
      return new Uint8Array(await retry.arrayBuffer());
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}
