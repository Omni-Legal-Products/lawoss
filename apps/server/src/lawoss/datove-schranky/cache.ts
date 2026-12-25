/**
 * LAWOSS: šifrovaná lokální SQLite cache pro Poštu datových schránek a našeptávač kontaktů.
 *
 * Všechny citlivé údaje (předměty, jména, adresy, značky, cesty spisů, ZFO a doručenky) jsou na disku
 * zašifrovány AES-256-GCM klíčem uloženým v `OAuthVault`. Cache nikdy nekontaktuje ISDS a nepoužívá žádné
 * nativní závislosti navíc (`bun:sqlite` v testech, `node:sqlite` v Node 24 / Electronu).
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SQLQueryBindings } from "bun:sqlite";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { OAuthVault, oauthVaultPath, vaultLock } from "../../file-storage/oauth/vault.js";
import type { ServerConfig } from "../../types.js";
import type { Direction, MessageEnvelope, MessageId } from "./isds-runtime.js";
import { PROCESS_STATES, mailboxStatePath, type MessageState, type ProcessState } from "./mailbox-state.js";
import type { DataBoxAccountId, DataBoxDraft, DataBoxDraftInput } from "./model.js";

export const DEFAULT_MAX_BLOB_BYTES = 256 * 1024 * 1024;
const CACHE_KEY_ENTRY = JSON.stringify(["datove-schranky-cache-key", 1]);
const cacheKeySchema = z.strictObject({ version: z.literal(1), keyBase64: z.string().min(40).max(64) });
const legacyEntrySchema = z.strictObject({ read: z.boolean(), process: z.enum(PROCESS_STATES) });
const legacyFileSchema = z.strictObject({ version: z.literal(1), entries: z.record(z.string().max(64), legacyEntrySchema) });
const DEFAULT_LOCAL_STATE: MessageState = { read: false, process: "nevyrizeno" };

type Statement = {
  run: (...params: SQLQueryBindings[]) => void;
  get: (...params: SQLQueryBindings[]) => unknown;
  all: (...params: SQLQueryBindings[]) => unknown[];
};

type SqliteHandle = {
  prepare: (sql: string) => Statement;
  exec: (sql: string) => void;
  close: () => void;
};

export type CachedImportRef = {
  workspaceId: string;
  matterPath: string;
  inputId: string;
};

export type CachedMailboxRow = MessageEnvelope & {
  local: MessageState;
  hasZfo: boolean;
  hasDelivery: boolean;
  imported: CachedImportRef | null;
};

export type CachedContact = {
  id: string;
  name: string | null;
  ic: string | null;
  type: string | null;
  address: string | null;
  publicAuthority: boolean | null;
  lastSeenTs: number;
  hitCount: number;
};

export type CacheQuery = {
  direction: Direction;
  periodDays?: number;
  q?: string;
  unreadOnly?: boolean;
  process?: ProcessState;
  unimportedOnly?: boolean;
  offset?: number;
  limit?: number;
};

export type CacheQueryResult = {
  messages: CachedMailboxRow[];
  total: number;
  nextOffset: number | null;
  syncedAt: number | null;
  counts: {
    total: number;
    unread: number;
    openProcess: number;
    unimported: number;
  };
};

export type SyncWatermark = {
  lastSyncedAt: number;
  newestDeliveryTs: number | null;
  oldestDeliveryTs: number | null;
};

type IndexedEnvelope = {
  key: string;
  direction: Direction;
  dmId: MessageId;
  deliveryTs: number;
  envelope: MessageEnvelope;
  local: MessageState;
  hasZfo: boolean;
  hasDelivery: boolean;
  imported: CachedImportRef | null;
  searchHaystack: string;
};

const DDL = `
CREATE TABLE IF NOT EXISTS ds_envelopes (
  account_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  dm_id TEXT NOT NULL,
  delivery_ts INTEGER NOT NULL,
  status INTEGER,
  local_read INTEGER NOT NULL DEFAULT 0,
  local_process TEXT NOT NULL DEFAULT 'nevyrizeno',
  has_zfo INTEGER NOT NULL DEFAULT 0,
  has_delivery INTEGER NOT NULL DEFAULT 0,
  imported_flag INTEGER NOT NULL DEFAULT 0,
  import_enc BLOB,
  envelope_enc BLOB NOT NULL,
  PRIMARY KEY (account_id, direction, dm_id)
);
CREATE INDEX IF NOT EXISTS idx_ds_env_sort ON ds_envelopes(account_id, direction, delivery_ts DESC);

CREATE TABLE IF NOT EXISTS ds_blobs (
  account_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  dm_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  last_used_ts INTEGER NOT NULL,
  data_enc BLOB NOT NULL,
  PRIMARY KEY (account_id, direction, dm_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_ds_blobs_lru ON ds_blobs(last_used_ts ASC);

CREATE TABLE IF NOT EXISTS ds_contacts (
  account_id TEXT NOT NULL,
  db_id TEXT NOT NULL,
  last_seen_ts INTEGER NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  contact_enc BLOB NOT NULL,
  PRIMARY KEY (account_id, db_id)
);

CREATE TABLE IF NOT EXISTS ds_sync_watermarks (
  account_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  last_synced_at INTEGER NOT NULL,
  newest_delivery_ts INTEGER,
  oldest_delivery_ts INTEGER,
  PRIMARY KEY (account_id, direction)
);

CREATE TABLE IF NOT EXISTS ds_legacy_states (
  own_db_id TEXT NOT NULL,
  dm_id TEXT NOT NULL,
  local_read INTEGER NOT NULL DEFAULT 0,
  local_process TEXT NOT NULL DEFAULT 'nevyrizeno',
  PRIMARY KEY (own_db_id, dm_id)
);

CREATE TABLE IF NOT EXISTS ds_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ds_drafts (
  draft_id TEXT PRIMARY KEY,
  updated_ts INTEGER NOT NULL,
  draft_enc BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ds_drafts_updated ON ds_drafts(updated_ts DESC);
`;

export function dataBoxCachePath(config: Pick<ServerConfig, "configPath">): string {
  return join(dirname(oauthVaultPath(config)), "datove-schranky-cache.sqlite");
}

function normalizeSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

function buildHaystack(envelope: MessageEnvelope): string {
  return normalizeSearch(
    [
      envelope.id,
      envelope.annotation,
      envelope.senderName,
      envelope.senderBoxId,
      envelope.recipientName,
      envelope.recipientBoxId,
      envelope.senderRefNumber,
      envelope.senderIdent,
      envelope.recipientRefNumber,
      envelope.recipientIdent,
      envelope.toHands,
    ]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join("\n"),
  );
}

function deliveryTimestamp(iso: string | null): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  throw new ApiError(500, "data_box_cache_corrupt", "Encrypted data box cache entry is missing.");
}

function encryptBytes(key: Buffer, aad: string, plaintext: Uint8Array): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

function decryptBytes(key: Buffer, aad: string, raw: unknown): Buffer {
  const buf = asBuffer(raw);
  if (buf.byteLength < 28) {
    throw new ApiError(500, "data_box_cache_corrupt", "Encrypted data box cache entry is malformed.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
}

function decryptJson<T>(key: Buffer, aad: string, raw: unknown): T {
  return JSON.parse(decryptBytes(key, aad, raw).toString("utf8")) as T;
}

function encryptJson(key: Buffer, aad: string, value: unknown): Buffer {
  return encryptBytes(key, aad, Buffer.from(JSON.stringify(value), "utf8"));
}

async function openSqlite(path: string): Promise<SqliteHandle> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  if (typeof process.versions.bun === "string") {
    const { Database } = await import("bun:sqlite");
    const db = new Database(path, { create: true });
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
    db.exec(DDL);
    await chmod(path, 0o600).catch(() => undefined);
    return {
      prepare: (sql) => {
        const query = db.query<unknown, SQLQueryBindings[]>(sql);
        return {
          run: (...params) => { query.run(...params); },
          get: (...params) => query.get(...params),
          all: (...params) => query.all(...params),
        };
      },
      exec: (sql) => db.exec(sql),
      close: () => db.close(),
    };
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
  db.exec(DDL);
  await chmod(path, 0o600).catch(() => undefined);
  return {
    prepare: (sql) => db.prepare(sql) as unknown as Statement,
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
}

function asProcessState(value: unknown): ProcessState {
  return typeof value === "string" && PROCESS_STATES.includes(value as ProcessState)
    ? (value as ProcessState)
    : "nevyrizeno";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") {
    throw new ApiError(500, "data_box_cache_corrupt", "Unexpected SQLite row shape.");
  }
  return value as Record<string, unknown>;
}

export function createDataBoxCache(
  config: Pick<ServerConfig, "configPath">,
  options: { now?: () => number; maxBlobBytes?: number } = {},
) {
  const path = dataBoxCachePath(config);
  const legacyPath = mailboxStatePath(config);
  const vault = new OAuthVault(oauthVaultPath(config));
  const now = options.now ?? Date.now;
  const maxBlobBytes = options.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;

  let dbPromise: Promise<SqliteHandle> | null = null;
  let dbInstance: SqliteHandle | null = null;
  let masterKeyPromise: Promise<Buffer> | null = null;
  const subkeys = new Map<string, Buffer>();
  const indexByAccount = new Map<DataBoxAccountId, Map<string, IndexedEnvelope>>();
  let legacyMigrated = false;

  const getDb = async (): Promise<SqliteHandle> => {
    if (dbInstance) return dbInstance;
    if (!dbPromise) {
      dbPromise = openSqlite(path).then(async (db) => {
        dbInstance = db;
        await migrateLegacyOnce(db);
        return db;
      });
    }
    return dbPromise;
  };

  const migrateLegacyOnce = async (db: SqliteHandle) => {
    if (legacyMigrated) return;
    const marker = db.prepare("SELECT value FROM ds_meta WHERE key = ?").get("legacy_json_migrated");
    if (marker && typeof marker === "object" && "value" in marker && marker.value === "1") {
      legacyMigrated = true;
      return;
    }
    try {
      const raw = await readFile(legacyPath, "utf8");
      const parsed = legacyFileSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        const insert = db.prepare(
          "INSERT OR IGNORE INTO ds_legacy_states (own_db_id, dm_id, local_read, local_process) VALUES (?, ?, ?, ?)",
        );
        db.exec("BEGIN");
        try {
          for (const [compound, state] of Object.entries(parsed.data.entries)) {
            const sep = compound.indexOf(":");
            if (sep <= 0) continue;
            const ownDbId = compound.slice(0, sep);
            const dmId = compound.slice(sep + 1);
            insert.run(ownDbId, dmId, state.read ? 1 : 0, state.process);
          }
          db.prepare("INSERT OR REPLACE INTO ds_meta (key, value) VALUES (?, ?)").run("legacy_json_migrated", "1");
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT") && !(error instanceof SyntaxError)) {
        throw error;
      }
      db.prepare("INSERT OR REPLACE INTO ds_meta (key, value) VALUES (?, ?)").run("legacy_json_migrated", "1");
    }
    legacyMigrated = true;
  };

  const getMasterKey = async (): Promise<Buffer> => {
    if (!masterKeyPromise) {
      masterKeyPromise = vaultLock(`${vault.path}:datove-schranky-cache-key`, async () => {
        const existing = await vault.getEntry(CACHE_KEY_ENTRY, cacheKeySchema);
        if (existing) {
          const buf = Buffer.from(existing.keyBase64, "base64");
          if (buf.byteLength === 32) return buf;
        }
        const generated = randomBytes(32);
        await vault.setEntry(CACHE_KEY_ENTRY, cacheKeySchema, {
          version: 1,
          keyBase64: generated.toString("base64"),
        });
        return generated;
      });
    }
    return masterKeyPromise;
  };

  const keyFor = async (purpose: "envelopes" | "blobs" | "contacts" | "imports" | "drafts"): Promise<Buffer> => {
    const cached = subkeys.get(purpose);
    if (cached) return cached;
    const master = await getMasterKey();
    const derived = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), Buffer.from(`lawoss-isds-cache:${purpose}:v1`), 32));
    subkeys.set(purpose, derived);
    return derived;
  };

  const tx = <T>(db: SqliteHandle, work: () => T): T => {
    db.exec("BEGIN");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const loadAccountIndex = async (accountId: DataBoxAccountId): Promise<Map<string, IndexedEnvelope>> => {
    const existing = indexByAccount.get(accountId);
    if (existing) return existing;
    const db = await getDb();
    const envKey = await keyFor("envelopes");
    const impKey = await keyFor("imports");
    const rows = db
      .prepare(
        `SELECT direction, dm_id, delivery_ts, local_read, local_process, has_zfo, has_delivery, imported_flag, import_enc, envelope_enc
         FROM ds_envelopes WHERE account_id = ?`,
      )
      .all(accountId);
    const map = new Map<string, IndexedEnvelope>();
    for (const rawRow of rows) {
      const row = asRecord(rawRow);
      const direction = row.direction === "sent" ? "sent" : "received";
      const dmId = String(row.dm_id) as MessageId;
      const envelope = decryptJson<MessageEnvelope>(envKey, `lawoss-isds-v1:envelopes:${accountId}:${direction}:${dmId}`, row.envelope_enc);
      const imported =
        Number(row.imported_flag) === 1 && row.import_enc
          ? decryptJson<CachedImportRef>(impKey, `lawoss-isds-v1:imports:${accountId}:${direction}:${dmId}`, row.import_enc)
          : null;
      const key = `${direction}:${dmId}`;
      map.set(key, {
        key,
        direction,
        dmId,
        deliveryTs: Number(row.delivery_ts) || 0,
        envelope,
        local: { read: Number(row.local_read) === 1, process: asProcessState(row.local_process) },
        hasZfo: Number(row.has_zfo) === 1,
        hasDelivery: Number(row.has_delivery) === 1,
        imported,
        searchHaystack: buildHaystack(envelope),
      });
    }
    indexByAccount.set(accountId, map);
    return map;
  };

  return {
    path,
    async upsertEnvelopes(accountId: DataBoxAccountId, ownDbId: string, direction: Direction, envelopes: readonly MessageEnvelope[]): Promise<void> {
      if (envelopes.length === 0) return;
      const db = await getDb();
      const envKey = await keyFor("envelopes");
      const index = await loadAccountIndex(accountId);

      const findLegacy = db.prepare("SELECT local_read, local_process FROM ds_legacy_states WHERE own_db_id = ? AND dm_id = ?");
      const findExisting = db.prepare(
        "SELECT local_read, local_process, has_zfo, has_delivery, imported_flag, import_enc FROM ds_envelopes WHERE account_id = ? AND direction = ? AND dm_id = ?",
      );
      const upsert = db.prepare(
        `INSERT INTO ds_envelopes (
           account_id, direction, dm_id, delivery_ts, status, local_read, local_process, has_zfo, has_delivery, imported_flag, import_enc, envelope_enc
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, direction, dm_id) DO UPDATE SET
           delivery_ts = excluded.delivery_ts,
           status = excluded.status,
           envelope_enc = excluded.envelope_enc`,
      );

      tx(db, () => {
        for (const envelope of envelopes) {
          if (!envelope.id) continue;
          const dmId = envelope.id;
          const ts = deliveryTimestamp(envelope.deliveryTime);
          const aad = `lawoss-isds-v1:envelopes:${accountId}:${direction}:${dmId}`;
          const enc = encryptJson(envKey, aad, envelope);
          const existingRow = findExisting.get(accountId, direction, dmId);
          let local: MessageState = DEFAULT_LOCAL_STATE;
          let hasZfo = false;
          let hasDelivery = false;
          let imported: CachedImportRef | null = null;
          if (existingRow) {
            const r = asRecord(existingRow);
            local = { read: Number(r.local_read) === 1, process: asProcessState(r.local_process) };
            hasZfo = Number(r.has_zfo) === 1;
            hasDelivery = Number(r.has_delivery) === 1;
            const existingMem = index.get(`${direction}:${dmId}`);
            imported = existingMem?.imported ?? null;
            upsert.run(accountId, direction, dmId, ts, envelope.status, local.read ? 1 : 0, local.process, hasZfo ? 1 : 0, hasDelivery ? 1 : 0, Number(r.imported_flag), r.import_enc as Uint8Array | null, enc);
          } else {
            const legacyRow = findLegacy.get(ownDbId, dmId);
            if (legacyRow) {
              const lr = asRecord(legacyRow);
              local = { read: Number(lr.local_read) === 1, process: asProcessState(lr.local_process) };
            }
            upsert.run(accountId, direction, dmId, ts, envelope.status, local.read ? 1 : 0, local.process, 0, 0, 0, null, enc);
          }
          const key = `${direction}:${dmId}`;
          index.set(key, {
            key,
            direction,
            dmId,
            deliveryTs: ts,
            envelope,
            local,
            hasZfo,
            hasDelivery,
            imported,
            searchHaystack: buildHaystack(envelope),
          });
        }
      });
    },

    async queryEnvelopes(accountId: DataBoxAccountId, query: CacheQuery): Promise<CacheQueryResult> {
      const db = await getDb();
      const index = await loadAccountIndex(accountId);
      const wmRow = db
        .prepare("SELECT last_synced_at FROM ds_sync_watermarks WHERE account_id = ? AND direction = ?")
        .get(accountId, query.direction);
      const syncedAt = wmRow && typeof wmRow === "object" && "last_synced_at" in wmRow ? Number(wmRow.last_synced_at) : null;

      const cutoffTs = query.periodDays && query.periodDays > 0 ? now() - query.periodDays * 86_400_000 : null;
      const inDirection: IndexedEnvelope[] = [];
      for (const item of index.values()) {
        if (item.direction !== query.direction) continue;
        if (cutoffTs !== null && item.deliveryTs > 0 && item.deliveryTs < cutoffTs) continue;
        inDirection.push(item);
      }

      const counts = {
        total: inDirection.length,
        unread: 0,
        openProcess: 0,
        unimported: 0,
      };
      for (const item of inDirection) {
        if (item.direction === "received" && !item.local.read) counts.unread += 1;
        if (item.direction === "received" && item.local.process !== "vyrizeno") counts.openProcess += 1;
        if (!item.imported) counts.unimported += 1;
      }

      const tokens = query.q ? normalizeSearch(query.q).trim().split(/\s+/).filter(Boolean) : [];
      const filtered = inDirection.filter((item) => {
        if (query.unreadOnly && item.local.read) return false;
        if (query.process && item.local.process !== query.process) return false;
        if (query.unimportedOnly && item.imported !== null) return false;
        if (tokens.length > 0 && !tokens.every((token) => item.searchHaystack.includes(token))) return false;
        return true;
      });

      filtered.sort((a, b) => (b.deliveryTs - a.deliveryTs) || (b.dmId > a.dmId ? 1 : b.dmId < a.dmId ? -1 : 0));

      const offset = Math.max(0, query.offset ?? 0);
      const limit = Math.max(1, Math.min(200, query.limit ?? 100));
      const slice = filtered.slice(offset, offset + limit);
      const nextOffset = offset + slice.length < filtered.length ? offset + slice.length : null;

      return {
        messages: slice.map((item) => ({
          ...item.envelope,
          local: item.local,
          hasZfo: item.hasZfo,
          hasDelivery: item.hasDelivery,
          imported: item.imported,
        })),
        total: filtered.length,
        nextOffset,
        syncedAt,
        counts,
      };
    },

    /** Sent messages the recipient has not accepted yet; undeliverable ones (status 3 and 8) never will be. */
    async undeliveredSent(accountId: DataBoxAccountId): Promise<{ id: MessageId; deliveryTs: number }[]> {
      const index = await loadAccountIndex(accountId);
      return [...index.values()].flatMap(({ direction, dmId, deliveryTs, envelope }) =>
        direction === "sent" && envelope.acceptanceTime === null && envelope.status !== 3 && envelope.status !== 8 ? [{ id: dmId, deliveryTs }] : []);
    },

    async getLocalStates(accountId: DataBoxAccountId, ownDbId: string, messageIds: readonly string[]): Promise<Record<string, MessageState>> {
      if (messageIds.length === 0) return {};
      const db = await getDb();
      const index = await loadAccountIndex(accountId);
      const findLegacy = db.prepare("SELECT local_read, local_process FROM ds_legacy_states WHERE own_db_id = ? AND dm_id = ?");
      const out: Record<string, MessageState> = {};
      for (const id of messageIds) {
        const hit = index.get(`received:${id}`) ?? index.get(`sent:${id}`);
        if (hit) {
          out[id] = hit.local;
          continue;
        }
        const legacy = findLegacy.get(ownDbId, id);
        if (legacy) {
          const r = asRecord(legacy);
          out[id] = { read: Number(r.local_read) === 1, process: asProcessState(r.local_process) };
        } else {
          out[id] = DEFAULT_LOCAL_STATE;
        }
      }
      return out;
    },

    async setLocalState(accountId: DataBoxAccountId, ownDbId: string, messageId: MessageId, change: Partial<MessageState>): Promise<MessageState> {
      const db = await getDb();
      const index = await loadAccountIndex(accountId);
      const existingMem = index.get(`received:${messageId}`) ?? index.get(`sent:${messageId}`);
      const legacyRow = db.prepare("SELECT local_read, local_process FROM ds_legacy_states WHERE own_db_id = ? AND dm_id = ?").get(ownDbId, messageId);
      const current: MessageState = existingMem?.local ?? (legacyRow
        ? { read: Number(asRecord(legacyRow).local_read) === 1, process: asProcessState(asRecord(legacyRow).local_process) }
        : DEFAULT_LOCAL_STATE);
      const next: MessageState = {
        read: change.read ?? current.read,
        process: change.process ?? current.process,
      };
      tx(db, () => {
        db.prepare("INSERT OR REPLACE INTO ds_legacy_states (own_db_id, dm_id, local_read, local_process) VALUES (?, ?, ?, ?)")
          .run(ownDbId, messageId, next.read ? 1 : 0, next.process);
        db.prepare("UPDATE ds_envelopes SET local_read = ?, local_process = ? WHERE account_id = ? AND dm_id = ?")
          .run(next.read ? 1 : 0, next.process, accountId, messageId);
      });
      for (const dir of ["received", "sent"] as const) {
        const entry = index.get(`${dir}:${messageId}`);
        if (entry) entry.local = next;
      }
      return next;
    },

    async markImported(accountId: DataBoxAccountId, direction: Direction, messageId: MessageId, ref: CachedImportRef): Promise<void> {
      const db = await getDb();
      const impKey = await keyFor("imports");
      const enc = encryptJson(impKey, `lawoss-isds-v1:imports:${accountId}:${direction}:${messageId}`, ref);
      db.prepare("UPDATE ds_envelopes SET imported_flag = 1, import_enc = ? WHERE account_id = ? AND direction = ? AND dm_id = ?")
        .run(enc, accountId, direction, messageId);
      const index = await loadAccountIndex(accountId);
      const entry = index.get(`${direction}:${messageId}`);
      if (entry) entry.imported = ref;
    },

    async getBlob(accountId: DataBoxAccountId, direction: Direction, messageId: MessageId, kind: "zfo" | "delivery"): Promise<Uint8Array | null> {
      const db = await getDb();
      const row = db
        .prepare("SELECT data_enc FROM ds_blobs WHERE account_id = ? AND direction = ? AND dm_id = ? AND kind = ?")
        .get(accountId, direction, messageId, kind);
      if (!row) return null;
      const blobKey = await keyFor("blobs");
      const plain = decryptBytes(blobKey, `lawoss-isds-v1:blobs:${accountId}:${direction}:${messageId}:${kind}`, asRecord(row).data_enc);
      db.prepare("UPDATE ds_blobs SET last_used_ts = ? WHERE account_id = ? AND direction = ? AND dm_id = ? AND kind = ?")
        .run(now(), accountId, direction, messageId, kind);
      return plain;
    },

    async putBlob(accountId: DataBoxAccountId, direction: Direction, messageId: MessageId, kind: "zfo" | "delivery", bytes: Uint8Array): Promise<void> {
      if (bytes.byteLength > maxBlobBytes) return;
      const db = await getDb();
      const blobKey = await keyFor("blobs");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const enc = encryptBytes(blobKey, `lawoss-isds-v1:blobs:${accountId}:${direction}:${messageId}:${kind}`, bytes);
      const ts = now();

      tx(db, () => {
        db.prepare(
          `INSERT INTO ds_blobs (account_id, direction, dm_id, kind, sha256, byte_size, last_used_ts, data_enc)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, direction, dm_id, kind) DO UPDATE SET
             sha256 = excluded.sha256,
             byte_size = excluded.byte_size,
             last_used_ts = excluded.last_used_ts,
             data_enc = excluded.data_enc`,
        ).run(accountId, direction, messageId, kind, sha256, bytes.byteLength, ts, enc);

        const flagCol = kind === "zfo" ? "has_zfo" : "has_delivery";
        db.prepare(`UPDATE ds_envelopes SET ${flagCol} = 1 WHERE account_id = ? AND direction = ? AND dm_id = ?`).run(accountId, direction, messageId);

        const sumRow = asRecord(db.prepare("SELECT COALESCE(SUM(byte_size), 0) AS total FROM ds_blobs").get());
        let total = Number(sumRow.total);
        if (total > maxBlobBytes) {
          const oldest = db
            .prepare("SELECT account_id, direction, dm_id, kind, byte_size FROM ds_blobs ORDER BY last_used_ts ASC")
            .all();
          const del = db.prepare("DELETE FROM ds_blobs WHERE account_id = ? AND direction = ? AND dm_id = ? AND kind = ?");
          const clearZfo = db.prepare("UPDATE ds_envelopes SET has_zfo = 0 WHERE account_id = ? AND direction = ? AND dm_id = ?");
          const clearDelivery = db.prepare("UPDATE ds_envelopes SET has_delivery = 0 WHERE account_id = ? AND direction = ? AND dm_id = ?");
          for (const rawVictim of oldest) {
            if (total <= maxBlobBytes) break;
            const v = asRecord(rawVictim);
            const vAcc = String(v.account_id) as DataBoxAccountId;
            const vDir = v.direction === "sent" ? "sent" : "received";
            const vMsg = String(v.dm_id) as MessageId;
            const vKind = String(v.kind);
            if (vAcc === accountId && vDir === direction && vMsg === messageId && vKind === kind) continue;
            del.run(vAcc, vDir, vMsg, vKind);
            (vKind === "zfo" ? clearZfo : clearDelivery).run(vAcc, vDir, vMsg);
            const idx = indexByAccount.get(vAcc)?.get(`${vDir}:${vMsg}`);
            if (idx) {
              if (vKind === "zfo") idx.hasZfo = false;
              else idx.hasDelivery = false;
            }
            total -= Number(v.byte_size);
          }
        }
      });

      const idx = indexByAccount.get(accountId)?.get(`${direction}:${messageId}`);
      if (idx) {
        if (kind === "zfo") idx.hasZfo = true;
        else idx.hasDelivery = true;
      }
    },

    async getWatermark(accountId: DataBoxAccountId, direction: Direction): Promise<SyncWatermark | null> {
      const db = await getDb();
      const row = db
        .prepare("SELECT last_synced_at, newest_delivery_ts, oldest_delivery_ts FROM ds_sync_watermarks WHERE account_id = ? AND direction = ?")
        .get(accountId, direction);
      if (!row) return null;
      const r = asRecord(row);
      return {
        lastSyncedAt: Number(r.last_synced_at),
        newestDeliveryTs: r.newest_delivery_ts === null ? null : Number(r.newest_delivery_ts),
        oldestDeliveryTs: r.oldest_delivery_ts === null ? null : Number(r.oldest_delivery_ts),
      };
    },

    async setWatermark(accountId: DataBoxAccountId, direction: Direction, mark: SyncWatermark): Promise<void> {
      const db = await getDb();
      db.prepare(
        `INSERT INTO ds_sync_watermarks (account_id, direction, last_synced_at, newest_delivery_ts, oldest_delivery_ts)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(account_id, direction) DO UPDATE SET
           last_synced_at = excluded.last_synced_at,
           newest_delivery_ts = CASE
             WHEN ds_sync_watermarks.newest_delivery_ts IS NULL THEN excluded.newest_delivery_ts
             WHEN excluded.newest_delivery_ts IS NULL THEN ds_sync_watermarks.newest_delivery_ts
             ELSE MAX(ds_sync_watermarks.newest_delivery_ts, excluded.newest_delivery_ts)
           END,
           oldest_delivery_ts = CASE
             WHEN ds_sync_watermarks.oldest_delivery_ts IS NULL THEN excluded.oldest_delivery_ts
             WHEN excluded.oldest_delivery_ts IS NULL THEN ds_sync_watermarks.oldest_delivery_ts
             ELSE MIN(ds_sync_watermarks.oldest_delivery_ts, excluded.oldest_delivery_ts)
           END`,
      ).run(accountId, direction, mark.lastSyncedAt, mark.newestDeliveryTs, mark.oldestDeliveryTs);
    },

    async upsertContacts(
      accountId: DataBoxAccountId,
      contacts: readonly { id: string; name: string | null; ic?: string | null; type?: string | null; address?: string | null; publicAuthority?: boolean | null }[],
    ): Promise<void> {
      if (contacts.length === 0) return;
      const db = await getDb();
      const contactKey = await keyFor("contacts");
      const ts = now();
      const getExisting = db.prepare("SELECT hit_count, contact_enc FROM ds_contacts WHERE account_id = ? AND db_id = ?");
      const upsert = db.prepare(
        `INSERT INTO ds_contacts (account_id, db_id, last_seen_ts, hit_count, contact_enc)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(account_id, db_id) DO UPDATE SET
           last_seen_ts = excluded.last_seen_ts,
           hit_count = excluded.hit_count,
           contact_enc = excluded.contact_enc`,
      );

      tx(db, () => {
        for (const contact of contacts) {
          if (!/^[a-z0-9]{7}$/.test(contact.id)) continue;
          const prevRow = getExisting.get(accountId, contact.id);
          let prevData: Omit<CachedContact, "lastSeenTs" | "hitCount"> | null = null;
          let hits = 1;
          if (prevRow) {
            const pr = asRecord(prevRow);
            hits = Number(pr.hit_count) + 1;
            prevData = decryptJson<Omit<CachedContact, "lastSeenTs" | "hitCount">>(
              contactKey,
              `lawoss-isds-v1:contacts:${accountId}:${contact.id}`,
              pr.contact_enc,
            );
          }
          const merged = {
            id: contact.id,
            name: contact.name ?? prevData?.name ?? null,
            ic: contact.ic ?? prevData?.ic ?? null,
            type: contact.type ?? prevData?.type ?? null,
            address: contact.address ?? prevData?.address ?? null,
            publicAuthority: contact.publicAuthority ?? prevData?.publicAuthority ?? null,
          };
          const enc = encryptJson(contactKey, `lawoss-isds-v1:contacts:${accountId}:${contact.id}`, merged);
          upsert.run(accountId, contact.id, ts, hits, enc);
        }
      });
    },

    async searchContacts(accountId: DataBoxAccountId, query = "", limit = 20): Promise<CachedContact[]> {
      const db = await getDb();
      const contactKey = await keyFor("contacts");
      const rows = db
        .prepare("SELECT db_id, last_seen_ts, hit_count, contact_enc FROM ds_contacts WHERE account_id = ? ORDER BY hit_count DESC, last_seen_ts DESC")
        .all(accountId);
      const tokens = normalizeSearch(query).trim().split(/\s+/).filter(Boolean);
      const matches: CachedContact[] = [];
      for (const rawRow of rows) {
        const r = asRecord(rawRow);
        const dbId = String(r.db_id);
        const payload = decryptJson<Omit<CachedContact, "lastSeenTs" | "hitCount">>(
          contactKey,
          `lawoss-isds-v1:contacts:${accountId}:${dbId}`,
          r.contact_enc,
        );
        if (tokens.length > 0) {
          const hay = normalizeSearch([payload.id, payload.name, payload.ic, payload.address].filter(Boolean).join(" "));
          if (!tokens.every((token) => hay.includes(token))) continue;
        }
        matches.push({ ...payload, lastSeenTs: Number(r.last_seen_ts), hitCount: Number(r.hit_count) });
        if (matches.length >= limit) break;
      }
      return matches;
    },

    async listDrafts(filter?: { workspaceId?: string; matterPath?: string }): Promise<DataBoxDraft[]> {
      const db = await getDb();
      const draftKey = await keyFor("drafts");
      const rows = db.prepare("SELECT draft_id, draft_enc FROM ds_drafts ORDER BY updated_ts DESC").all();
      const out: DataBoxDraft[] = [];
      for (const rawRow of rows) {
        const r = asRecord(rawRow);
        const draftId = String(r.draft_id);
        const draft = decryptJson<DataBoxDraft>(draftKey, `lawoss-isds-v1:drafts:${draftId}`, r.draft_enc);
        if (filter?.workspaceId !== undefined && draft.workspaceId !== filter.workspaceId) continue;
        if (filter?.matterPath !== undefined && draft.matterPath !== filter.matterPath) continue;
        out.push(draft);
      }
      return out;
    },

    async getDraft(draftId: string): Promise<DataBoxDraft | null> {
      const db = await getDb();
      const row = db.prepare("SELECT draft_enc FROM ds_drafts WHERE draft_id = ?").get(draftId);
      if (!row) return null;
      const draftKey = await keyFor("drafts");
      return decryptJson<DataBoxDraft>(draftKey, `lawoss-isds-v1:drafts:${draftId}`, asRecord(row).draft_enc);
    },

    async upsertDraft(input: DataBoxDraftInput): Promise<DataBoxDraft> {
      const db = await getDb();
      const draftKey = await keyFor("drafts");
      const ts = now();
      const draft: DataBoxDraft = { ...input, updatedAt: ts };
      const enc = encryptJson(draftKey, `lawoss-isds-v1:drafts:${input.id}`, draft);
      db.prepare(
        `INSERT INTO ds_drafts (draft_id, updated_ts, draft_enc)
         VALUES (?, ?, ?)
         ON CONFLICT(draft_id) DO UPDATE SET updated_ts = excluded.updated_ts, draft_enc = excluded.draft_enc`,
      ).run(input.id, ts, enc);
      return draft;
    },

    async deleteDraft(draftId: string): Promise<boolean> {
      const db = await getDb();
      const existed = Boolean(db.prepare("SELECT 1 FROM ds_drafts WHERE draft_id = ?").get(draftId));
      db.prepare("DELETE FROM ds_drafts WHERE draft_id = ?").run(draftId);
      return existed;
    },

    async wipeAccount(accountId: DataBoxAccountId): Promise<void> {
      indexByAccount.delete(accountId);
      const db = await getDb();
      tx(db, () => {
        db.prepare("DELETE FROM ds_envelopes WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM ds_blobs WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM ds_contacts WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM ds_sync_watermarks WHERE account_id = ?").run(accountId);
      });
    },

    close(): void {
      indexByAccount.clear();
      subkeys.clear();
      masterKeyPromise = null;
      dbPromise = null;
      if (dbInstance) {
        dbInstance.close();
        dbInstance = null;
      }
    },
  };
}

export type DataBoxCache = ReturnType<typeof createDataBoxCache>;
