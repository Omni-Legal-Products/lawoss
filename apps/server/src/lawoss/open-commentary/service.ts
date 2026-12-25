import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  CommentaryCaseCardDetail,
  CommentaryCatalogItem,
  CommentaryCatalogResponse,
  CommentaryLawDetail,
  CommentaryNewsResponse,
  CommentaryProvisionDetail,
  CommentaryResolveResponse,
  CommentarySearchHit,
  CommentarySupplementDetail,
  CommentarySupplementKind,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import type { ServerConfig } from "../../types.js";
import { OpenCommentaryDb } from "./db.js";
import { OpenCommentaryCitationIndex } from "./citation-index.js";
import { COMMENTARY_PARSER_VERSION } from "./parser.js";

const WATCH_INTERVAL_MS = 6 * 60 * 60 * 1000;
import { OpenCommentarySync, type FetchLike } from "./sync.js";
import { PrimarySourceVerifier } from "./verify-primary.js";

export function resolveOpenCommentaryBaseDir(config: Pick<ServerConfig, "configPath">): string {
  return config.configPath ? dirname(resolve(config.configPath)) : join(homedir(), ".config", "legalwork");
}

export class OpenCommentaryService {
  readonly db: OpenCommentaryDb;
  readonly sync: OpenCommentarySync;
  readonly verifier: PrimarySourceVerifier;
  readonly citationIndex: OpenCommentaryCitationIndex;

  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private watchStartTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: {
    config?: Pick<ServerConfig, "configPath">;
    baseDir?: string;
    fetchImpl?: FetchLike;
  } = {}) {
    const baseDir = options.baseDir ?? (options.config ? resolveOpenCommentaryBaseDir(options.config) : join(homedir(), ".config", "legalwork"));
    const fetchImpl = options.fetchImpl ?? fetch;
    this.db = new OpenCommentaryDb(baseDir);
    this.sync = new OpenCommentarySync(this.db, fetchImpl);
    this.verifier = new PrimarySourceVerifier(fetchImpl);
    this.citationIndex = new OpenCommentaryCitationIndex(this.db, fetchImpl);
  }

  getCatalog(options: {
    jurisdiction?: string;
    q?: string;
    syncedOnly?: boolean;
    pinnedOnly?: boolean;
    limit?: number;
  } = {}): Promise<CommentaryCatalogResponse> {
    return this.sync.getCatalog(options);
  }

  async refreshCatalog(): Promise<CommentaryCatalogResponse> {
    await this.sync.refreshCatalogIfStale(true);
    return this.db.queryCatalog({ limit: 1200 });
  }

  togglePin(repo: string, pinned: boolean): Promise<CommentaryCatalogItem | null> {
    return this.db.togglePin(repo, pinned);
  }

  async getLaw(repo: string, ensureSynced = true): Promise<CommentaryLawDetail | null> {
    const existing = await this.db.getLawDetail(repo);
    if (!existing) return null;
    // Zákon s kapitolami, ale bez ustanovení (zaindexovaný starším parserom, MČ 16. 12. 2026: CSP 160/2015 „0 §“)
    // sa nevracia z cache, ale stiahne a spracuje znova (`syncLaw` ho pustí ďalej).
    if (existing.item.syncState === "indexed" && existing.chapters.length > 0 && existing.item.provisionCount > 0) {
      const parsedWith = await this.db.getMeta(`parser_version:${repo}`);
      if (!ensureSynced || parsedWith === String(COMMENTARY_PARSER_VERSION)) return existing;
      // Spracované starším parserom (napr. bez nadpisov §): stiahne sa znova; bez siete ostane pôvodný obsah.
      try {
        return (await this.sync.syncLaw(repo, true)) ?? existing;
      } catch {
        await this.db.setSyncState(repo, "indexed");
        return (await this.db.getLawDetail(repo)) ?? existing;
      }
    }
    if (!ensureSynced) return existing;
    return this.sync.syncLaw(repo, false);
  }

  syncLaw(repo: string, force = true): Promise<CommentaryLawDetail | null> {
    return this.sync.syncLaw(repo, force);
  }

  clearLawCache(repo: string): Promise<CommentaryCatalogItem | null> {
    return this.db.clearLawCache(repo);
  }

  async getProvision(repo: string, provisionKey: string): Promise<CommentaryProvisionDetail | null> {
    const existing = await this.db.getProvision(repo, provisionKey);
    if (existing) return existing;
    const entry = await this.db.getCatalogEntry(repo);
    if (!entry) return null;
    if (entry.syncState !== "indexed") {
      await this.sync.syncLaw(repo, false);
      const synced = await this.db.getProvision(repo, provisionKey);
      if (synced) return synced;
    }
    const sharedKey = await this.citationIndex.findSharedProvisionKey(repo, provisionKey).catch(() => null);
    if (sharedKey) return this.db.getProvision(repo, sharedKey);
    return null;
  }

  resolveCitation(options: {
    q: string;
    jurisdiction?: string;
    limit?: number;
  }): Promise<CommentaryResolveResponse> {
    return this.citationIndex.resolve(options);
  }

  async getSupplement(repo: string, kind: CommentarySupplementKind): Promise<CommentarySupplementDetail | null> {
    const existing = await this.db.getSupplement(repo, kind);
    if (existing) return existing;
    const entry = await this.db.getCatalogEntry(repo);
    if (!entry) return null;
    if (entry.syncState !== "indexed") {
      await this.sync.syncLaw(repo, false);
      return this.db.getSupplement(repo, kind);
    }
    return null;
  }

  async getCaseCard(repo: string, cardId: string): Promise<CommentaryCaseCardDetail | null> {
    const existing = await this.db.getCaseCard(repo, cardId);
    if (existing) return existing;
    const entry = await this.db.getCatalogEntry(repo);
    if (!entry) return null;
    if (entry.syncState !== "indexed") {
      await this.sync.syncLaw(repo, false);
      return this.db.getCaseCard(repo, cardId);
    }
    return null;
  }

  searchText(options: {
    q: string;
    jurisdiction?: string;
    repo?: string;
    limit?: number;
  }): Promise<CommentarySearchHit[]> {
    return this.db.searchProvisions(options);
  }

  async verifyPrimary(repo: string, provisionKey: string): Promise<PrimaryVerificationResult | null> {
    const entry = await this.db.getCatalogEntry(repo);
    if (!entry) return null;
    const provision = await this.getProvision(repo, provisionKey).catch(() => null);
    return this.verifier.verifyProvision({
      jurisdiction: entry.jurisdiction,
      lawNumber: entry.lawNumber,
      provisionKey,
      provisionLabel: provision?.provisionLabel ?? `§ ${provisionKey}`,
      consolidationDate: provision?.consolidationDate ?? entry.consolidationDate,
    });
  }

  /**
   * Sledovanie novín (MČ 16. 12. 2026): zoznam komentárov sa skontroluje pri štarte a potom každých 6 hodín,
   * aj keď advokát Komentáre neotvorí; zmenené pripnuté komentáre sa stiahnu samé na pozadí.
   */
  startWatching(options: { initialDelayMs?: number; intervalMs?: number } = {}): void {
    if (this.watchTimer) return;
    const run = () => {
      void this.checkForUpdates().catch(() => undefined);
    };
    this.watchStartTimer = setTimeout(run, options.initialDelayMs ?? 20_000);
    this.watchTimer = setInterval(run, options.intervalMs ?? WATCH_INTERVAL_MS);
    this.watchStartTimer.unref?.();
    this.watchTimer.unref?.();
  }

  /** Jedna kontrola: obnoví zoznam (najviac raz za 6 hodín) a pripnuté zmenené komentáre stiahne znova. */
  async checkForUpdates(): Promise<{ autoUpdated: string[] }> {
    await this.sync.refreshCatalogIfStale(false);
    const pinned = await this.db.queryCatalog({ pinnedOnly: true, limit: 1200 });
    const autoUpdated: string[] = [];
    for (const item of pinned.items) {
      if (item.syncState !== "stale") continue;
      try {
        await this.sync.syncLaw(item.repo, true);
        await this.db.markNewsAutoUpdated(item.repo);
        autoUpdated.push(item.repo);
      } catch {
        // Bez siete ostane pôvodný obsah a stav „Obnoviť“; skúsi sa pri ďalšej kontrole.
      }
    }
    return { autoUpdated };
  }

  listNews(): Promise<CommentaryNewsResponse> {
    return this.db.listNews();
  }

  clearNews(repos?: readonly string[]): Promise<void> {
    return this.db.clearNews(repos);
  }

  close(): void {
    if (this.watchStartTimer) clearTimeout(this.watchStartTimer);
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchStartTimer = null;
    this.watchTimer = null;
    this.db.close();
  }
}
