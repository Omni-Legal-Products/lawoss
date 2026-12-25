import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  CommentaryCaseCardDetail,
  CommentaryCaseCardSummary,
  CommentaryCatalogItem,
  CommentaryCatalogResponse,
  CommentaryChapterSummary,
  CommentaryCrossRef,
  CommentaryJurisdiction,
  CommentaryLawDetail,
  CommentaryNewsItem,
  CommentaryNewsResponse,
  CommentaryProvisionDetail,
  CommentaryProvisionSections,
  CommentaryProvisionSummary,
  CommentarySearchHit,
  CommentarySupplementDetail,
  CommentarySupplementKind,
  CommentarySupplementSummary,
  CommentarySyncState,
} from "@legalwork/types/open-commentary";
import { DEFAULT_PINNED_CODICES, DEFAULT_PINNED_MAP } from "./bootstrap-catalog.js";
import {
  COMMENTARY_PARSER_VERSION,
  extractHumanTitle,
  extractLawNumber,
  extractShortCode,
  parseJurisdiction,
  SECONDARY_SOURCE_NOTICE,
  type ParsedLawRepository,
} from "./parser.js";

const MAX_CACHE_BYTES = 250 * 1024 * 1024;

type SqlParam = string | number | bigint | Uint8Array | null;

/**
 * Jurisdiction filter: "all", one code ("sk"), a comma list ("cz,sk", as the reader sends it)
 * or the legacy "cz-sk". Unknown characters are dropped so the codes stay plain SQL parameters.
 */
export function parseJurisdictionFilter(value: string | undefined): string[] {
  const raw = value?.trim().toLowerCase() ?? "";
  if (!raw || raw === "all") return [];
  return [...new Set(raw.split(/[,\s-]+/).filter((code) => /^[a-z]{2}$/.test(code)))];
}

function pushJurisdictionFilter(value: string | undefined, conditions: string[], params: SqlParam[]): void {
  const codes = parseJurisdictionFilter(value);
  if (codes.length === 0) return;
  conditions.push(`c.jurisdiction IN (${codes.map(() => "?").join(", ")})`);
  params.push(...codes);
}

interface SqliteAdapter {
  run: (sql: string, params?: readonly SqlParam[]) => void;
  get: <T>(sql: string, params?: readonly SqlParam[]) => T | null;
  all: <T>(sql: string, params?: readonly SqlParam[]) => T[];
  exec: (sql: string) => void;
  close: () => void;
}

async function openSqliteAdapter(filePath: string): Promise<SqliteAdapter> {
  mkdirSync(dirname(filePath), { recursive: true });
  if (typeof process.versions.bun === "string") {
    const { Database } = await import("bun:sqlite");
    const db = new Database(filePath, { create: true });
    // `db.query` cachuje prepared statements a explicitné `db.close(false)` uvoľní WAL aj na Windows.
    return {
      run: (sql, params = []) => {
        db.query(sql).run(...params);
      },
      get: <T>(sql: string, params: readonly SqlParam[] = []) =>
        (db.query(sql).get(...params) as T | null) ?? null,
      all: <T>(sql: string, params: readonly SqlParam[] = []) =>
        db.query(sql).all(...params) as T[],
      exec: (sql) => {
        db.exec(sql);
      },
      close: () => {
        db.close(false);
      },
    };
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(filePath);
  const cache = new Map<string, ReturnType<typeof db.prepare>>();
  const stmt = (sql: string) => {
    let cached = cache.get(sql);
    if (!cached) {
      cached = db.prepare(sql);
      cache.set(sql, cached);
    }
    return cached;
  };
  return {
    run: (sql, params = []) => {
      stmt(sql).run(...params);
    },
    get: <T>(sql: string, params: readonly SqlParam[] = []) =>
      (stmt(sql).get(...params) as T | undefined) ?? null,
    all: <T>(sql: string, params: readonly SqlParam[] = []) =>
      stmt(sql).all(...params) as T[],
    exec: (sql) => {
      db.exec(sql);
    },
    close: () => {
      cache.clear();
      db.close();
    },
  };
}

export interface CatalogChanges {
  added: string[];
  updated: string[];
}

export interface CatalogUpsertItem {
  repo: string;
  jurisdiction?: string;
  lawNumber?: string | null;
  shortCode?: string | null;
  title?: string | null;
  description?: string | null;
  url?: string;
  defaultBranch: string;
  updatedAt: string;
}

interface CatalogRow {
  repo: string;
  jurisdiction: string;
  law_number: string | null;
  short_code: string | null;
  title: string;
  description: string | null;
  url: string;
  default_branch: string;
  updated_at: string;
  default_pinned: number;
  user_pinned: number | null;
  sync_state: string;
  consolidation_date: string | null;
  provision_count: number;
  chapter_count: number;
  case_card_count: number;
  size_bytes: number;
  last_accessed_at: number;
}

function toCatalogItem(row: CatalogRow): CommentaryCatalogItem {
  const defaultPinned = row.default_pinned === 1;
  const pinned = row.user_pinned !== null ? row.user_pinned === 1 : defaultPinned;
  return {
    repo: row.repo,
    jurisdiction: (row.jurisdiction || "cz") as CommentaryJurisdiction,
    lawNumber: row.law_number,
    shortCode: row.short_code,
    title: row.title,
    description: row.description,
    url: row.url,
    defaultBranch: row.default_branch,
    updatedAt: row.updated_at,
    pinned,
    defaultPinned,
    syncState: (row.sync_state || "remote") as CommentarySyncState,
    consolidationDate: row.consolidation_date,
    provisionCount: row.provision_count,
    chapterCount: row.chapter_count,
    caseCardCount: row.case_card_count,
    sizeBytes: row.size_bytes,
  };
}

function buildFtsMatchQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .replace(/[^\p{L}\p{N}_]+/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 1)
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token}"*`).join(" AND ");
}

function extractSearchSnippet(markdown: string, query: string): string {
  const plain = markdown
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>#|]/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "";
  const terms = query
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  const normalized = plain
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  let hitIdx = -1;
  for (const term of terms) {
    const idx = normalized.indexOf(term);
    if (idx >= 0 && (hitIdx === -1 || idx < hitIdx)) hitIdx = idx;
  }
  if (hitIdx === -1) return plain.slice(0, 220) + (plain.length > 220 ? " …" : "");
  const start = Math.max(0, hitIdx - 80);
  const end = Math.min(plain.length, hitIdx + 160);
  return `${start > 0 ? "… " : ""}${plain.slice(start, end)}${end < plain.length ? " …" : ""}`;
}

export class OpenCommentaryDb {
  readonly filePath: string;
  private adapter: SqliteAdapter | null = null;
  private openPromise: Promise<SqliteAdapter> | null = null;
  private closed = false;

  constructor(dataDir: string) {
    this.filePath = join(dataDir, "cache", "open-commentary.sqlite");
  }

  private async ensureOpen(): Promise<SqliteAdapter> {
    if (this.closed) throw new Error("OpenCommentaryDb is closed.");
    if (this.adapter) return this.adapter;
    if (!this.openPromise) {
      this.openPromise = (async () => {
        const adapter = await openSqliteAdapter(this.filePath);
        adapter.exec(`
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = NORMAL;
          PRAGMA busy_timeout = 5000;
          PRAGMA foreign_keys = ON;

          CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS catalog (
            repo TEXT PRIMARY KEY,
            jurisdiction TEXT NOT NULL,
            law_number TEXT,
            short_code TEXT,
            title TEXT NOT NULL,
            description TEXT,
            url TEXT NOT NULL,
            default_branch TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            default_pinned INTEGER NOT NULL DEFAULT 0,
            sync_state TEXT NOT NULL DEFAULT 'remote',
            consolidation_date TEXT,
            provision_count INTEGER NOT NULL DEFAULT 0,
            chapter_count INTEGER NOT NULL DEFAULT 0,
            case_card_count INTEGER NOT NULL DEFAULT 0,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            last_accessed_at INTEGER NOT NULL DEFAULT 0
          );

          CREATE TABLE IF NOT EXISTS user_pins (
            repo TEXT PRIMARY KEY,
            pinned INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS chapters (
            repo TEXT NOT NULL,
            filename TEXT NOT NULL,
            title TEXT NOT NULL,
            part_label TEXT,
            range_label TEXT,
            sort_order INTEGER NOT NULL,
            provision_count INTEGER NOT NULL DEFAULT 0,
            summary_md TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (repo, filename)
          );

          CREATE TABLE IF NOT EXISTS provisions (
            id TEXT PRIMARY KEY,
            repo TEXT NOT NULL,
            chapter_file TEXT NOT NULL,
            provision_key TEXT NOT NULL,
            provision_label TEXT NOT NULL,
            heading TEXT NOT NULL,
            sort_order INTEGER NOT NULL,
            sections_json TEXT NOT NULL,
            cross_refs_json TEXT NOT NULL,
            case_refs_json TEXT NOT NULL,
            raw_md TEXT NOT NULL,
            source_url TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_provisions_repo_key ON provisions(repo, provision_key);
          CREATE INDEX IF NOT EXISTS idx_provisions_repo_order ON provisions(repo, sort_order);

          CREATE TABLE IF NOT EXISTS supplements (
            repo TEXT NOT NULL,
            kind TEXT NOT NULL,
            filename TEXT NOT NULL,
            title TEXT NOT NULL,
            raw_md TEXT NOT NULL,
            source_url TEXT NOT NULL,
            PRIMARY KEY (repo, kind, filename)
          );

          CREATE TABLE IF NOT EXISTS case_cards (
            repo TEXT NOT NULL,
            card_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            court TEXT,
            case_number TEXT,
            date TEXT,
            title TEXT NOT NULL,
            raw_md TEXT NOT NULL,
            source_url TEXT NOT NULL,
            PRIMARY KEY (repo, card_id)
          );

          CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
            repo,
            law_number,
            short_code,
            title,
            description,
            tokenize = 'unicode61 remove_diacritics 2'
          );

          CREATE VIRTUAL TABLE IF NOT EXISTS provisions_fts USING fts5(
            id UNINDEXED,
            repo UNINDEXED,
            provision_label,
            heading,
            body,
            tokenize = 'unicode61 remove_diacritics 2'
          );
        `);

        this.seedBootstrapCatalog(adapter);
        this.adapter = adapter;
        return adapter;
      })();
    }
    return this.openPromise;
  }

  private seedBootstrapCatalog(db: SqliteAdapter): void {
    const countRow = db.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM catalog");
    if ((countRow?.cnt ?? 0) > 0) return;

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const seed of DEFAULT_PINNED_CODICES) {
        db.run(
          `INSERT OR IGNORE INTO catalog (
            repo, jurisdiction, law_number, short_code, title, description, url,
            default_branch, updated_at, default_pinned, sync_state
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'remote')`,
          [
            seed.repo,
            seed.jurisdiction,
            seed.lawNumber,
            seed.shortCode,
            seed.title,
            seed.description,
            seed.url,
            seed.defaultBranch,
            seed.updatedAt,
          ],
        );
        db.run(
          `INSERT INTO catalog_fts (repo, law_number, short_code, title, description)
           VALUES (?, ?, ?, ?, ?)`,
          [seed.repo, seed.lawNumber, seed.shortCode, seed.title, seed.description],
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  async getMeta(key: string): Promise<string | null> {
    const db = await this.ensureOpen();
    return db.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    const db = await this.ensureOpen();
    db.run(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [key, value],
    );
  }

  /** Vráti nové komentáre a stiahnuté komentáre, ktorých obsah sa na GitHube zmenil. */
  async upsertCatalog(items: readonly CatalogUpsertItem[]): Promise<CatalogChanges> {
    if (items.length === 0) return { added: [], updated: [] };
    const db = await this.ensureOpen();
    const before = new Map(
      db
        .all<{ repo: string; sync_state: string; updated_at: string }>("SELECT repo, sync_state, updated_at FROM catalog")
        .map((row) => [row.repo, row]),
    );
    const changes: CatalogChanges = { added: [], updated: [] };
    for (const item of items) {
      const previous = before.get(item.repo);
      if (!previous) changes.added.push(item.repo);
      else if (previous.sync_state === "indexed" && previous.updated_at !== item.updatedAt) changes.updated.push(item.repo);
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of items) {
        const jur = item.jurisdiction ?? parseJurisdiction(item.repo, item.description);
        const lawNumber = extractLawNumber(item.repo, item.description, item.lawNumber);
        const shortCode = item.shortCode ?? extractShortCode(item.repo);
        const title = extractHumanTitle(item.repo, item.description, item.title);
        const url = item.url ?? `https://github.com/LexaurinTheDog/${item.repo}`;
        const defaultPinned = DEFAULT_PINNED_MAP.has(item.repo) ? 1 : 0;

        db.run(
          `INSERT INTO catalog (
            repo, jurisdiction, law_number, short_code, title, description, url,
            default_branch, updated_at, default_pinned
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(repo) DO UPDATE SET
            jurisdiction = excluded.jurisdiction,
            law_number = COALESCE(excluded.law_number, catalog.law_number),
            short_code = COALESCE(excluded.short_code, catalog.short_code),
            title = excluded.title,
            description = COALESCE(excluded.description, catalog.description),
            url = excluded.url,
            default_branch = excluded.default_branch,
            updated_at = excluded.updated_at,
            default_pinned = excluded.default_pinned,
            sync_state = CASE
              WHEN catalog.sync_state = 'indexed' AND catalog.updated_at <> excluded.updated_at THEN 'stale'
              ELSE catalog.sync_state
            END`,
          [
            item.repo,
            jur,
            lawNumber,
            shortCode,
            title,
            item.description ?? null,
            url,
            item.defaultBranch,
            item.updatedAt,
            defaultPinned,
          ],
        );
      }

      db.exec("DELETE FROM catalog_fts");
      db.exec(`
        INSERT INTO catalog_fts (repo, law_number, short_code, title, description)
        SELECT repo, COALESCE(law_number, ''), COALESCE(short_code, ''), title, COALESCE(description, '')
        FROM catalog
      `);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return changes;
  }

  async queryCatalog(options: {
    jurisdiction?: string;
    q?: string;
    syncedOnly?: boolean;
    pinnedOnly?: boolean;
    limit?: number;
  } = {}): Promise<CommentaryCatalogResponse> {
    const db = await this.ensureOpen();
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 1200);
    const conditions: string[] = [];
    const params: SqlParam[] = [];

    pushJurisdictionFilter(options.jurisdiction, conditions, params);
    if (options.syncedOnly) {
      conditions.push("c.sync_state IN ('indexed', 'stale')");
    }
    if (options.pinnedOnly) {
      conditions.push("COALESCE(p.pinned, c.default_pinned) = 1");
    }

    const ftsQuery = options.q ? buildFtsMatchQuery(options.q) : null;
    if (ftsQuery) {
      conditions.push(
        "(c.repo IN (SELECT repo FROM catalog_fts WHERE catalog_fts MATCH ?) OR LOWER(c.title) LIKE ? OR LOWER(COALESCE(c.law_number, '')) LIKE ? OR LOWER(COALESCE(c.short_code, '')) LIKE ?)",
      );
      const like = `%${options.q!.trim().toLowerCase()}%`;
      params.push(ftsQuery, like, like, like);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.all<CatalogRow>(
      `SELECT c.*, p.pinned AS user_pinned
       FROM catalog c
       LEFT JOIN user_pins p ON p.repo = c.repo
       ${whereClause}
       ORDER BY COALESCE(p.pinned, c.default_pinned) DESC,
                CASE c.sync_state WHEN 'indexed' THEN 0 WHEN 'stale' THEN 1 ELSE 2 END ASC,
                c.title COLLATE NOCASE ASC
       LIMIT ?`,
      [...params, limit],
    );

    const stats = db.get<{ total: number; indexed: number; bytes: number }>(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN sync_state IN ('indexed', 'stale') THEN 1 ELSE 0 END) AS indexed,
        COALESCE(SUM(size_bytes), 0) AS bytes
       FROM catalog`,
    );

    return {
      items: rows.map(toCatalogItem),
      totalCount: stats?.total ?? 0,
      indexedCount: stats?.indexed ?? 0,
      cacheBytes: stats?.bytes ?? 0,
      lastSyncedAt: await this.getMeta("catalog_synced_at"),
    };
  }

  async recordNews(changes: CatalogChanges, at = new Date().toISOString()): Promise<void> {
    if (changes.added.length === 0 && changes.updated.length === 0) return;
    const news = await this.readNews();
    for (const repo of changes.added) news[repo] = { kind: "new", at, autoUpdated: false };
    for (const repo of changes.updated) if (news[repo]?.kind !== "new") news[repo] = { kind: "updated", at, autoUpdated: false };
    await this.setMeta("news", JSON.stringify(news));
  }

  async markNewsAutoUpdated(repo: string): Promise<void> {
    const news = await this.readNews();
    if (!news[repo]) return;
    news[repo] = { ...news[repo], autoUpdated: true };
    await this.setMeta("news", JSON.stringify(news));
  }

  async listNews(): Promise<CommentaryNewsResponse> {
    const news = await this.readNews();
    const items: CommentaryNewsItem[] = [];
    for (const [repo, entry] of Object.entries(news)) {
      const item = await this.getCatalogEntry(repo);
      if (item) items.push({ repo, kind: entry.kind, at: entry.at, autoUpdated: entry.autoUpdated, item });
    }
    items.sort((a, b) => b.at.localeCompare(a.at) || a.item.title.localeCompare(b.item.title));
    return {
      items,
      newCount: items.filter((entry) => entry.kind === "new").length,
      updatedCount: items.filter((entry) => entry.kind === "updated").length,
      checkedAt: await this.getMeta("catalog_synced_at"),
    };
  }

  /** Bez zoznamu označí ako videné všetko. */
  async clearNews(repos?: readonly string[]): Promise<void> {
    if (!repos) {
      await this.setMeta("news", "{}");
      return;
    }
    const news = await this.readNews();
    for (const repo of repos) delete news[repo];
    await this.setMeta("news", JSON.stringify(news));
  }

  private async readNews(): Promise<Record<string, { kind: "new" | "updated"; at: string; autoUpdated: boolean }>> {
    try {
      const parsed = JSON.parse((await this.getMeta("news")) ?? "{}") as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, { kind: "new" | "updated"; at: string; autoUpdated: boolean }>) : {};
    } catch {
      return {};
    }
  }

  async getCatalogEntry(repo: string): Promise<CommentaryCatalogItem | null> {
    const db = await this.ensureOpen();
    const row = db.get<CatalogRow>(
      `SELECT c.*, p.pinned AS user_pinned
       FROM catalog c
       LEFT JOIN user_pins p ON p.repo = c.repo
       WHERE c.repo = ?`,
      [repo],
    );
    return row ? toCatalogItem(row) : null;
  }

  async togglePin(repo: string, pinned: boolean): Promise<CommentaryCatalogItem | null> {
    const db = await this.ensureOpen();
    const existing = await this.getCatalogEntry(repo);
    if (!existing) return null;
    db.run(
      `INSERT INTO user_pins (repo, pinned, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(repo) DO UPDATE SET pinned = excluded.pinned, updated_at = excluded.updated_at`,
      [repo, pinned ? 1 : 0, Date.now()],
    );
    return this.getCatalogEntry(repo);
  }

  async setSyncState(repo: string, state: CommentarySyncState): Promise<void> {
    const db = await this.ensureOpen();
    db.run("UPDATE catalog SET sync_state = ? WHERE repo = ?", [state, repo]);
  }

  async replaceLawContent(repo: string, parsed: ParsedLawRepository, sizeBytes: number): Promise<void> {
    const db = await this.ensureOpen();
    const now = Date.now();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.run("DELETE FROM chapters WHERE repo = ?", [repo]);
      db.run("DELETE FROM provisions WHERE repo = ?", [repo]);
      db.run("DELETE FROM supplements WHERE repo = ?", [repo]);
      db.run("DELETE FROM case_cards WHERE repo = ?", [repo]);
      db.run("DELETE FROM provisions_fts WHERE repo = ?", [repo]);
      db.run(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [`parser_version:${repo}`, String(COMMENTARY_PARSER_VERSION)],
      );

      for (const ch of parsed.chapters) {
        db.run(
          `INSERT INTO chapters (repo, filename, title, part_label, range_label, sort_order, provision_count, summary_md)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [repo, ch.filename, ch.title, ch.partLabel, ch.rangeLabel, ch.sortOrder, ch.provisionCount, ch.summaryMd],
        );
      }

      for (const p of parsed.provisions) {
        const id = `${repo}:${p.provisionKey}`;
        db.run(
          `INSERT OR REPLACE INTO provisions (
            id, repo, chapter_file, provision_key, provision_label, heading,
            sort_order, sections_json, cross_refs_json, case_refs_json, raw_md, source_url
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            repo,
            p.chapterFile,
            p.provisionKey,
            p.provisionLabel,
            p.heading,
            p.sortOrder,
            JSON.stringify(p.sections),
            JSON.stringify(p.crossRefs),
            JSON.stringify(p.caseNumberRefs),
            p.rawMarkdown,
            p.sourceUrl,
          ],
        );
        db.run(
          `INSERT INTO provisions_fts (id, repo, provision_label, heading, body) VALUES (?, ?, ?, ?, ?)`,
          [id, repo, p.provisionLabel, p.heading, p.rawMarkdown],
        );
      }

      for (const s of parsed.supplements) {
        db.run(
          `INSERT INTO supplements (repo, kind, filename, title, raw_md, source_url)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [repo, s.kind, s.filename, s.title, s.markdown, s.sourceUrl],
        );
      }

      for (const card of parsed.caseCards) {
        db.run(
          `INSERT INTO case_cards (repo, card_id, filename, court, case_number, date, title, raw_md, source_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            repo,
            card.cardId,
            card.filename,
            card.court,
            card.caseNumber,
            card.date,
            card.title,
            card.markdown,
            card.sourceUrl,
          ],
        );
      }

      db.run(
        `UPDATE catalog SET
          sync_state = 'indexed',
          consolidation_date = ?,
          provision_count = ?,
          chapter_count = ?,
          case_card_count = ?,
          size_bytes = ?,
          last_accessed_at = ?
         WHERE repo = ?`,
        [
          parsed.consolidationDate,
          parsed.provisions.length,
          parsed.chapters.length,
          parsed.caseCards.length,
          sizeBytes,
          now,
          repo,
        ],
      );

      this.evictExcessCache(db, repo);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private evictExcessCache(db: SqliteAdapter, protectedRepo: string): void {
    const totalRow = db.get<{ bytes: number }>("SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM catalog");
    let total = totalRow?.bytes ?? 0;
    if (total <= MAX_CACHE_BYTES) return;

    const candidates = db.all<{ repo: string; size_bytes: number }>(
      `SELECT c.repo, c.size_bytes
       FROM catalog c
       LEFT JOIN user_pins p ON p.repo = c.repo
       WHERE c.sync_state IN ('indexed', 'stale')
         AND c.repo <> ?
         AND COALESCE(p.pinned, c.default_pinned) = 0
       ORDER BY c.last_accessed_at ASC`,
      [protectedRepo],
    );

    for (const candidate of candidates) {
      if (total <= MAX_CACHE_BYTES) break;
      this.clearLawRows(db, candidate.repo);
      total -= candidate.size_bytes;
    }
  }

  private clearLawRows(db: SqliteAdapter, repo: string): void {
    db.run("DELETE FROM chapters WHERE repo = ?", [repo]);
    db.run("DELETE FROM provisions WHERE repo = ?", [repo]);
    db.run("DELETE FROM supplements WHERE repo = ?", [repo]);
    db.run("DELETE FROM case_cards WHERE repo = ?", [repo]);
    db.run("DELETE FROM provisions_fts WHERE repo = ?", [repo]);
    db.run(
      `UPDATE catalog SET sync_state = 'remote', provision_count = 0, chapter_count = 0, case_card_count = 0, size_bytes = 0 WHERE repo = ?`,
      [repo],
    );
  }

  async clearLawCache(repo: string): Promise<CommentaryCatalogItem | null> {
    const db = await this.ensureOpen();
    db.exec("BEGIN IMMEDIATE");
    try {
      this.clearLawRows(db, repo);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return this.getCatalogEntry(repo);
  }

  async getLawDetail(repo: string): Promise<CommentaryLawDetail | null> {
    const db = await this.ensureOpen();
    const item = await this.getCatalogEntry(repo);
    if (!item) return null;

    db.run("UPDATE catalog SET last_accessed_at = ? WHERE repo = ?", [Date.now(), repo]);

    const chapters = db.all<{
      filename: string;
      title: string;
      part_label: string | null;
      range_label: string | null;
      sort_order: number;
      provision_count: number;
    }>(
      `SELECT filename, title, part_label, range_label, sort_order, provision_count
       FROM chapters WHERE repo = ? ORDER BY sort_order ASC`,
      [repo],
    ).map((r): CommentaryChapterSummary => ({
      filename: r.filename,
      title: r.title,
      partLabel: r.part_label,
      rangeLabel: r.range_label,
      sortOrder: r.sort_order,
      provisionCount: r.provision_count,
    }));

    const provisions = db.all<{
      provision_key: string;
      provision_label: string;
      heading: string;
      chapter_file: string;
      sort_order: number;
    }>(
      `SELECT provision_key, provision_label, heading, chapter_file, sort_order
       FROM provisions WHERE repo = ? ORDER BY sort_order ASC`,
      [repo],
    ).map((r): CommentaryProvisionSummary => ({
      provisionKey: r.provision_key,
      provisionLabel: r.provision_label,
      heading: r.heading,
      chapterFile: r.chapter_file,
      sortOrder: r.sort_order,
    }));

    const supplements = db.all<{
      kind: string;
      filename: string;
      title: string;
    }>(
      `SELECT kind, filename, title FROM supplements WHERE repo = ? ORDER BY filename ASC`,
      [repo],
    ).map((r): CommentarySupplementSummary => ({
      kind: r.kind as CommentarySupplementKind,
      filename: r.filename,
      title: r.title,
    }));

    const caseCards = db.all<{
      card_id: string;
      filename: string;
      court: string | null;
      case_number: string | null;
      date: string | null;
      title: string;
      source_url: string;
    }>(
      `SELECT card_id, filename, court, case_number, date, title, source_url
       FROM case_cards WHERE repo = ? ORDER BY filename ASC`,
      [repo],
    ).map((r): CommentaryCaseCardSummary => ({
      cardId: r.card_id,
      filename: r.filename,
      court: r.court,
      caseNumber: r.case_number,
      date: r.date,
      title: r.title,
      sourceUrl: r.source_url,
    }));

    return {
      item,
      chapters,
      provisions,
      supplements,
      caseCards,
      secondarySourceNotice: SECONDARY_SOURCE_NOTICE,
    };
  }

  async getProvision(repo: string, provisionKey: string): Promise<CommentaryProvisionDetail | null> {
    const db = await this.ensureOpen();
    const item = await this.getCatalogEntry(repo);
    if (!item) return null;

    const normalizedKey = provisionKey.replace(/^§\s*/i, "").trim().toLowerCase();
    const row = db.get<{
      chapter_file: string;
      provision_key: string;
      provision_label: string;
      heading: string;
      sort_order: number;
      sections_json: string;
      cross_refs_json: string;
      case_refs_json: string;
      raw_md: string;
      source_url: string;
    }>(
      `SELECT chapter_file, provision_key, provision_label, heading, sort_order,
              sections_json, cross_refs_json, case_refs_json, raw_md, source_url
       FROM provisions WHERE repo = ? AND provision_key = ?`,
      [repo, normalizedKey],
    );
    if (!row) return null;

    db.run("UPDATE catalog SET last_accessed_at = ? WHERE repo = ?", [Date.now(), repo]);

    const chapter = db.get<{ title: string }>(
      "SELECT title FROM chapters WHERE repo = ? AND filename = ?",
      [repo, row.chapter_file],
    );
    const prev = db.get<{ provision_key: string }>(
      "SELECT provision_key FROM provisions WHERE repo = ? AND sort_order < ? ORDER BY sort_order DESC LIMIT 1",
      [repo, row.sort_order],
    );
    const next = db.get<{ provision_key: string }>(
      "SELECT provision_key FROM provisions WHERE repo = ? AND sort_order > ? ORDER BY sort_order ASC LIMIT 1",
      [repo, row.sort_order],
    );

    const caseRefNumbers = JSON.parse(row.case_refs_json) as string[];
    const allCards = db.all<{
      card_id: string;
      filename: string;
      court: string | null;
      case_number: string | null;
      date: string | null;
      title: string;
      source_url: string;
    }>(
      "SELECT card_id, filename, court, case_number, date, title, source_url FROM case_cards WHERE repo = ?",
      [repo],
    );

    const normalizedCaseRefs = caseRefNumbers.map((c) => c.toLowerCase().replace(/\s+/g, ""));
    const linkedCaseCards: CommentaryCaseCardSummary[] = allCards
      .filter((card) => {
        const cn = (card.case_number ?? "").toLowerCase().replace(/\s+/g, "");
        return cn && normalizedCaseRefs.some((ref) => cn.includes(ref) || ref.includes(cn));
      })
      .map((card) => ({
        cardId: card.card_id,
        filename: card.filename,
        court: card.court,
        caseNumber: card.case_number,
        date: card.date,
        title: card.title,
        sourceUrl: card.source_url,
      }));

    return {
      repo,
      lawTitle: item.title,
      lawNumber: item.lawNumber,
      jurisdiction: item.jurisdiction,
      chapterFile: row.chapter_file,
      chapterTitle: chapter?.title ?? row.chapter_file,
      provisionKey: row.provision_key,
      provisionLabel: row.provision_label,
      heading: row.heading,
      consolidationDate: item.consolidationDate,
      sections: JSON.parse(row.sections_json) as CommentaryProvisionSections,
      crossRefs: JSON.parse(row.cross_refs_json) as CommentaryCrossRef[],
      linkedCaseCards,
      rawMarkdown: row.raw_md,
      sourceUrl: row.source_url,
      prevProvisionKey: prev?.provision_key ?? null,
      nextProvisionKey: next?.provision_key ?? null,
      secondarySourceNotice: SECONDARY_SOURCE_NOTICE,
    };
  }

  async getSupplement(repo: string, kind: CommentarySupplementKind): Promise<CommentarySupplementDetail | null> {
    const db = await this.ensureOpen();
    const row = db.get<{
      kind: string;
      filename: string;
      title: string;
      raw_md: string;
      source_url: string;
    }>(
      "SELECT kind, filename, title, raw_md, source_url FROM supplements WHERE repo = ? AND kind = ? LIMIT 1",
      [repo, kind],
    );
    if (!row) return null;
    return {
      repo,
      kind: row.kind as CommentarySupplementKind,
      filename: row.filename,
      title: row.title,
      markdown: row.raw_md,
      sourceUrl: row.source_url,
      secondarySourceNotice: SECONDARY_SOURCE_NOTICE,
    };
  }

  async getCaseCard(repo: string, cardId: string): Promise<CommentaryCaseCardDetail | null> {
    const db = await this.ensureOpen();
    const row = db.get<{
      card_id: string;
      filename: string;
      court: string | null;
      case_number: string | null;
      date: string | null;
      title: string;
      raw_md: string;
      source_url: string;
    }>(
      "SELECT card_id, filename, court, case_number, date, title, raw_md, source_url FROM case_cards WHERE repo = ? AND card_id = ?",
      [repo, cardId],
    );
    if (!row) return null;
    return {
      repo,
      cardId: row.card_id,
      filename: row.filename,
      court: row.court,
      caseNumber: row.case_number,
      date: row.date,
      title: row.title,
      markdown: row.raw_md,
      sourceUrl: row.source_url,
      secondarySourceNotice: SECONDARY_SOURCE_NOTICE,
    };
  }

  async searchProvisions(options: {
    q: string;
    jurisdiction?: string;
    repo?: string;
    limit?: number;
  }): Promise<CommentarySearchHit[]> {
    const db = await this.ensureOpen();
    const match = buildFtsMatchQuery(options.q);
    if (!match) return [];
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const conditions = ["provisions_fts MATCH ?"];
    const params: SqlParam[] = [match];

    if (options.repo) {
      conditions.push("p.repo = ?");
      params.push(options.repo);
    }
    pushJurisdictionFilter(options.jurisdiction, conditions, params);

    const rows = db.all<{
      repo: string;
      law_title: string;
      law_number: string | null;
      jurisdiction: string;
      provision_key: string;
      provision_label: string;
      heading: string;
      raw_md: string;
      rank: number;
    }>(
      `SELECT p.repo, c.title AS law_title, c.law_number, c.jurisdiction,
              p.provision_key, p.provision_label, p.heading, p.raw_md,
              bm25(provisions_fts, 2.0, 2.0, 1.0) AS rank
       FROM provisions_fts
       JOIN provisions p ON p.id = provisions_fts.id
       JOIN catalog c ON c.repo = p.repo
       WHERE ${conditions.join(" AND ")}
       ORDER BY rank ASC
       LIMIT ?`,
      [...params, limit],
    );

    return rows.map((row) => ({
      repo: row.repo,
      lawTitle: row.law_title,
      lawNumber: row.law_number,
      jurisdiction: (row.jurisdiction || "cz") as CommentaryJurisdiction,
      provisionKey: row.provision_key,
      provisionLabel: row.provision_label,
      heading: row.heading,
      snippet: extractSearchSnippet(row.raw_md, options.q),
      rank: row.rank,
    }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.adapter) {
      this.adapter.close();
      this.adapter = null;
    }
  }
}
