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
import { setImmediate } from "node:timers/promises";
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
  largeVolumeOnly?: boolean;
  offset?: number;
  limit?: number;
};

export type CacheQueryResult = {
  messages: CachedMailboxRow[];
  total: number;
  nextOffset: number | null;
  syncedAt: number | null;
  partial: boolean;
  counts: {
    total: number;
    unread: number;
    openProcess: number;
    unimported: number;
  };
};

const cursorSchema = z.strictObject({
  from: z.string().min(1).max(40),
  to: z.string().min(1).max(40),
  offset: z.number().int().nonnegative(),
});
export type SyncCursor = z.infer<typeof cursorSchema>;

const watermarkSchema = z.strictObject({
  lastSyncedAt: z.number().nullable(),
  newestDeliveryTs: z.number().nullable(),
  oldestDeliveryTs: z.number().nullable(),
  listing: cursorSchema.extend({
    days: z.number().int().positive(),
    startedAt: z.number(),
    newestDeliveryTs: z.number().nullable(),
  }).nullable(),
  recheck: cursorSchema.nullable(),
});
export type SyncWatermark = z.infer<typeof watermarkSchema>;

function readWatermark(db: SqliteHandle, accountId: DataBoxAccountId, direction: Direction): SyncWatermark | null {
  const row = db.prepare("SELECT progress FROM ds_sync_progress WHERE account_id = ? AND direction = ?")
    .get(accountId, direction);
  return row ? watermarkSchema.parse(JSON.parse(String(asRecord(row).progress))) : null;
}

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
CREATE INDEX IF NOT EXISTS idx_ds_env_page ON ds_envelopes(account_id, direction, delivery_ts DESC, dm_id DESC);
DROP INDEX IF EXISTS idx_ds_env_sort;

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

-- Legacy watermarks may describe an incomplete five-page window. Keep the envelopes and rescan once.
CREATE TABLE IF NOT EXISTS ds_sync_progress (
  account_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  progress TEXT NOT NULL,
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
  let legacyMigrated = false;

  const getDb = (): Promise<SqliteHandle> => {
    if (!dbPromise) {
      dbPromise = openSqlite(path).then(async (db) => {
        dbInstance = db;
        db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
        db.exec(DDL);
        await chmod(path, 0o600).catch(() => undefined);
        await migrateLegacyOnce(db);
        return db;
      }).catch((failure) => {
        try {
          dbInstance?.close();
        } catch (cleanup) {
          throw new AggregateError([failure, cleanup], "Failed to initialize and close the data box cache");
        }
        dbInstance = null;
        dbPromise = null;
        throw failure;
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

  // Keep the SQLite cursor out of the event loop. Keyset paging bounds each read and
  // lets another request run between batches, even when many delivery times coincide.
  async function* envelopePages(db: SqliteHandle, accountId: DataBoxAccountId, direction: Direction, cutoff: number) {
    const size = 128;
    const statement = db.prepare(
      `SELECT delivery_ts, dm_id, local_read, local_process, has_zfo, has_delivery, imported_flag, import_enc, envelope_enc
       FROM ds_envelopes WHERE account_id = ? AND direction = ? AND (delivery_ts <= 0 OR delivery_ts >= ?)
       AND (delivery_ts, dm_id) < (?, ?) ORDER BY delivery_ts DESC, dm_id DESC LIMIT ?`,
    );
    let before = Number.MAX_SAFE_INTEGER;
    let id = "";
    while (true) {
      const rows = statement.all(accountId, direction, cutoff, before, id, size);
      if (!rows.length) return;
      const last = asRecord(rows[rows.length - 1]);
      before = Number(last.delivery_ts);
      id = String(last.dm_id);
      yield rows;
      if (rows.length < size) return;
      await setImmediate();
    }
  }

  function localState(raw: unknown): MessageState {
    if (!raw) return DEFAULT_LOCAL_STATE;
    const row = asRecord(raw);
    return { read: Number(row.local_read) === 1, process: asProcessState(row.local_process) };
  }

  function stateReader(db: SqliteHandle, accountId: DataBoxAccountId, ownDbId: string) {
    const current = db.prepare(
      "SELECT local_read, local_process FROM ds_envelopes WHERE account_id = ? AND direction = ? AND dm_id = ?",
    );
    const legacy = db.prepare("SELECT local_read, local_process FROM ds_legacy_states WHERE own_db_id = ? AND dm_id = ?");
    return (id: string) => localState(
      current.get(accountId, "received", id) ?? current.get(accountId, "sent", id) ?? legacy.get(ownDbId, id),
    );
  }

  return {
    path,
    async upsertEnvelopes(accountId: DataBoxAccountId, ownDbId: string, direction: Direction, envelopes: readonly MessageEnvelope[]): Promise<void> {
      if (envelopes.length === 0) return;
      const db = await getDb();
      const envKey = await keyFor("envelopes");

      const findLegacy = db.prepare("SELECT local_read, local_process FROM ds_legacy_states WHERE own_db_id = ? AND dm_id = ?");
      const upsert = db.prepare(
        `INSERT INTO ds_envelopes (
           account_id, direction, dm_id, delivery_ts, status, local_read, local_process, envelope_enc
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
          const local = localState(findLegacy.get(ownDbId, dmId));
          upsert.run(accountId, direction, dmId, ts, envelope.status, local.read ? 1 : 0, local.process, enc);
        }
      });
    },

    async queryEnvelopes(accountId: DataBoxAccountId, query: CacheQuery): Promise<CacheQueryResult> {
      const db = await getDb();
      const envKey = await keyFor("envelopes");
      const impKey = await keyFor("imports");
      const mark = readWatermark(db, accountId, query.direction);
      const cutoff = query.periodDays && query.periodDays > 0 ? now() - query.periodDays * 86_400_000 : 0;
      const offset = Math.max(0, query.offset ?? 0);
      const limit = Math.max(1, Math.min(200, query.limit ?? 100));
      const tokens = query.q ? normalizeSearch(query.q).trim().split(/\s+/).filter(Boolean) : [];
      const inspect = tokens.length > 0 || query.largeVolumeOnly;
      const counts = { total: 0, unread: 0, openProcess: 0, unimported: 0 };
      const messages: CachedMailboxRow[] = [];
      let total = 0;

      // Stream in stable page order. Only content filters need plaintext outside the requested page.
      for await (const rows of envelopePages(db, accountId, query.direction, cutoff)) {
        for (const raw of rows) {
          const row = asRecord(raw);
          const local = localState(row);
          const imported = Number(row.imported_flag) === 1;
          counts.total += 1;
          if (query.direction === "received" && !local.read) counts.unread += 1;
          if (query.direction === "received" && local.process !== "vyrizeno") counts.openProcess += 1;
          if (!imported) counts.unimported += 1;
          if (query.unreadOnly && local.read) continue;
          if (query.process && local.process !== query.process) continue;
          if (query.unimportedOnly && imported) continue;

          const onPage = total >= offset && messages.length < limit;
          if (!inspect && !onPage) {
            total += 1;
            continue;
          }
          const identity = `${accountId}:${query.direction}:${String(row.dm_id)}`;
          const envelope = decryptJson<MessageEnvelope>(envKey, `lawoss-isds-v1:envelopes:${identity}`, row.envelope_enc);
          if (query.largeVolumeOnly && !envelope.largeVolume) continue;
          if (tokens.length > 0) {
            const text = buildHaystack(envelope);
            if (!tokens.every((token) => text.includes(token))) continue;
          }
          total += 1;
          if (!onPage) continue;
          messages.push({
            ...envelope, local, hasZfo: Number(row.has_zfo) === 1, hasDelivery: Number(row.has_delivery) === 1,
            imported: imported ? decryptJson<CachedImportRef>(impKey, `lawoss-isds-v1:imports:${identity}`, row.import_enc) : null,
          });
        }
      }
      return {
        messages,
        total,
        nextOffset: offset + messages.length < total ? offset + messages.length : null,
        syncedAt: mark?.lastSyncedAt ?? null,
        partial: Boolean(mark?.listing || mark?.recheck),
        counts,
      };
    },

    /** Sent messages the recipient has not accepted yet; undeliverable ones (status 3 and 8) never will be. */
    async undeliveredSent(accountId: DataBoxAccountId): Promise<{ id: MessageId; deliveryTs: number }[]> {
      const db = await getDb();
      const envKey = await keyFor("envelopes");
      const waiting: { id: MessageId; deliveryTs: number }[] = [];
      for await (const rows of envelopePages(db, accountId, "sent", 0)) {
        for (const raw of rows) {
          const row = asRecord(raw);
          const env = decryptJson<MessageEnvelope>(envKey, `lawoss-isds-v1:envelopes:${accountId}:sent:${String(row.dm_id)}`, row.envelope_enc);
          if (env.id && env.acceptanceTime === null && env.status !== 3 && env.status !== 8) {
            waiting.push({ id: env.id, deliveryTs: Number(row.delivery_ts) });
          }
        }
      }
      return waiting;
    },

    async getLocalStates(accountId: DataBoxAccountId, ownDbId: string, messageIds: readonly string[]): Promise<Record<string, MessageState>> {
      if (messageIds.length === 0) return {};
      const readState = stateReader(await getDb(), accountId, ownDbId);
      return Object.fromEntries(messageIds.map((id) => [id, readState(id)]));
    },

    async setLocalState(accountId: DataBoxAccountId, ownDbId: string, messageId: MessageId, change: Partial<MessageState>): Promise<MessageState> {
      const db = await getDb();
      const current = stateReader(db, accountId, ownDbId)(messageId);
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
      return next;
    },

    async markImported(accountId: DataBoxAccountId, direction: Direction, messageId: MessageId, ref: CachedImportRef): Promise<void> {
      const db = await getDb();
      const impKey = await keyFor("imports");
      const enc = encryptJson(impKey, `lawoss-isds-v1:imports:${accountId}:${direction}:${messageId}`, ref);
      db.prepare("UPDATE ds_envelopes SET imported_flag = 1, import_enc = ? WHERE account_id = ? AND direction = ? AND dm_id = ?")
        .run(enc, accountId, direction, messageId);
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
            total -= Number(v.byte_size);
          }
        }
      });
    },

    async getWatermark(accountId: DataBoxAccountId, direction: Direction): Promise<SyncWatermark | null> {
      return readWatermark(await getDb(), accountId, direction);
    },

    async setWatermark(accountId: DataBoxAccountId, direction: Direction, mark: SyncWatermark): Promise<void> {
      const db = await getDb();
      db.prepare("INSERT OR REPLACE INTO ds_sync_progress (account_id, direction, progress) VALUES (?, ?, ?)")
        .run(accountId, direction, JSON.stringify(watermarkSchema.parse(mark)));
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
      const db = await getDb();
      tx(db, () => {
        db.prepare("DELETE FROM ds_envelopes WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM ds_blobs WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM ds_contacts WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM ds_sync_progress WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM ds_sync_watermarks WHERE account_id = ?").run(accountId);
      });
    },

    close(): void {
      dbInstance?.close();
      dbInstance = null;
      dbPromise = null;
      subkeys.clear();
      masterKeyPromise = null;
    },
  };
}

export type DataBoxCache = ReturnType<typeof createDataBoxCache>;
