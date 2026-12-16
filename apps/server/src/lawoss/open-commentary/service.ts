import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  CommentaryCaseCardDetail,
  CommentaryCatalogItem,
  CommentaryCatalogResponse,
  CommentaryLawDetail,
  CommentaryProvisionDetail,
  CommentarySearchHit,
  CommentarySupplementDetail,
  CommentarySupplementKind,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import type { ServerConfig } from "../../types.js";
import { OpenCommentaryDb } from "./db.js";
import { COMMENTARY_PARSER_VERSION } from "./parser.js";
import { OpenCommentarySync, type FetchLike } from "./sync.js";
import { PrimarySourceVerifier } from "./verify-primary.js";

export function resolveOpenCommentaryBaseDir(config: Pick<ServerConfig, "configPath">): string {
  return config.configPath ? dirname(resolve(config.configPath)) : join(homedir(), ".config", "legalwork");
}

export class OpenCommentaryService {
  readonly db: OpenCommentaryDb;
  readonly sync: OpenCommentarySync;
  readonly verifier: PrimarySourceVerifier;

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
      return this.db.getProvision(repo, provisionKey);
    }
    return null;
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

  close(): void {
    this.db.close();
  }
}
