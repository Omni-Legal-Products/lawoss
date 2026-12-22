/**
 * LAWOSS: pošta datovej schránky pre advokáta v appke (nie pre agenta). Jeden natívny súhlas otvorí reláciu schránky
 * na 15 minút; v nej zoznam, delta-sync, detail, prílohy a ZFO nepýtajú súhlas znova. Už stiahnuté obálky, kontakty
 * a ZFO sa ukladajú do šifrovanej lokálnej cache (`cache.ts`), takže offline prehliadanie a import z cache nikdy
 * nekontaktujú ISDS a nespúšťajú doručenie (§ 17 odst. 3 z. č. 300/2008 Sb.).
 */
import { ApiError } from "../../errors.js";
import type { HostDecisionPort } from "../host-decision.js";
import type { CacheQuery, DataBoxCache, SyncCursor, SyncWatermark } from "./cache.js";
import { renderDeliveryReceiptPdf } from "./delivery-pdf.js";
import { IsdsFailure, parseZfo, type Direction, type MessageEnvelope, type MessageId, type ParsedZfo } from "./isds-runtime.js";
import type { DataBoxAccount, DataBoxAccountId } from "./model.js";
import { withReceipt } from "./receipt.js";
import { confirmSignIn } from "./sign-in.js";
import type { DataBoxStore } from "./store.js";

/** The approval of a mailbox session belongs to the office, not to one client's project. */
export const MAILBOX_SCOPE = "lawoss-datove-schranky";
export const MAILBOX_SESSION_MS = 15 * 60 * 1000;
/** Opened messages kept in hot RAM for their attachments; larger messages stay in encrypted SQLite cache. */
export const MAILBOX_CACHE_BYTES = 64 * 1024 * 1024;
const SYNC_PAGE_SIZE = 100;
const SYNC_MAX_PAGES = 5;
/** Rechecking older undelivered messages may span months, so it reads larger pages (ISDS allows 1000 envelopes). */
const RECHECK_PAGE_SIZE = 1000;
const DELTA_SKEW_MS = 5 * 60 * 1000;
const DAY_MS = 86_400_000;

export type MailboxFile = { index: number; name: string; originalName: string | null; mimeType: string | null; metaType: string | null; size: number };
export type MailboxDetail = {
  envelope: MessageEnvelope;
  files: MailboxFile[];
  unreadableFiles: string[];
  delivery: { events: ParsedZfo["events"] } | null;
  signedSize: number;
};

type Opened = { key: string; zfo: Uint8Array; parsed: ParsedZfo; delivery: Uint8Array | null };

const closed = () => new ApiError(409, "data_box_mailbox_closed", "Open the data box first; LAWOSS asks for your consent to sign in.");
const missingFile = () => new ApiError(404, "data_box_attachment_not_found", "The message has no such attachment.");

function pragueDay(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}

function startListing(mark: SyncWatermark | null, days: number, startedAt: number): NonNullable<SyncWatermark["listing"]> {
  const windowStart = startedAt - days * DAY_MS;
  const newestDeliveryTs = mark?.newestDeliveryTs ?? null;
  const from = mark && mark.oldestDeliveryTs !== null && mark.oldestDeliveryTs <= windowStart && newestDeliveryTs !== null
    ? new Date(Math.max(windowStart, newestDeliveryTs - DELTA_SKEW_MS)).toISOString()
    : pragueDay(windowStart);
  // Pin both ends for the lifetime of this offset. New arrivals belong to the next delta.
  return { days, startedAt, newestDeliveryTs, from, to: new Date(startedAt).toISOString(), offset: 0 };
}

function contactsFromEnvelopes(envelopes: readonly MessageEnvelope[], ownDbId: string) {
  const contacts: { id: string; name: string | null; address: string | null }[] = [];
  for (const env of envelopes) {
    if (env.senderBoxId && env.senderBoxId !== ownDbId) {
      contacts.push({ id: env.senderBoxId, name: env.senderName, address: env.senderAddress });
    }
    if (env.recipientBoxId && env.recipientBoxId !== ownDbId) {
      contacts.push({ id: env.recipientBoxId, name: env.recipientName, address: env.recipientAddress });
    }
  }
  return contacts;
}

export function createMailbox(deps: { store: DataBoxStore; host: HostDecisionPort; cache?: DataBoxCache; now?: () => number }) {
  const now = deps.now ?? Date.now;
  const sessions = new Map<DataBoxAccountId, number>();
  const cache: Opened[] = [];
  const inFlight = new Map<string, Promise<Opened>>();
  const syncing = new Set<string>();

  const openUntil = (id: DataBoxAccountId): number | null => {
    const until = sessions.get(id);
    if (until === undefined) return null;
    if (until <= now()) { sessions.delete(id); return null; }
    return until;
  };
  const requireOpen = (id: DataBoxAccountId) => { if (openUntil(id) === null) throw closed(); };
  const remember = (entry: Opened) => {
    const size = entry.zfo.byteLength + (entry.delivery?.byteLength ?? 0);
    if (size > MAILBOX_CACHE_BYTES) return;
    const existing = cache.findIndex((item) => item.key === entry.key);
    if (existing >= 0) cache.splice(existing, 1);
    cache.unshift(entry);
    let total = 0;
    for (let index = 0; index < cache.length; index++) {
      total += cache[index]!.zfo.byteLength + (cache[index]!.delivery?.byteLength ?? 0);
      if (total > MAILBOX_CACHE_BYTES) { cache.splice(index); break; }
    }
  };
  const forget = (id: DataBoxAccountId) => {
    for (let index = cache.length - 1; index >= 0; index--) if (cache[index]!.key.startsWith(`${id}:`)) cache.splice(index, 1);
  };

  async function tryLocalBytes(id: DataBoxAccountId, direction: Direction, messageId: MessageId): Promise<Opened | null> {
    const key = `${id}:${direction}:${messageId}`;
    const hit = cache.find((item) => item.key === key);
    if (hit) return hit;
    if (!deps.cache) return null;
    const zfo = await deps.cache.getBlob(id, direction, messageId, "zfo");
    if (!zfo) return null;
    const parsed = parseZfo(zfo);
    if (parsed.kind !== "message" || parsed.envelope.id !== messageId) return null;
    const deliveryRaw = await deps.cache.getBlob(id, direction, messageId, "delivery");
    const entry: Opened = {
      key,
      zfo,
      parsed,
      delivery: deliveryRaw && deliveryOf(deliveryRaw, messageId) ? deliveryRaw : null,
    };
    remember(entry);
    return entry;
  }

  async function load(id: DataBoxAccountId, direction: Direction, messageId: MessageId): Promise<Opened> {
    const local = await tryLocalBytes(id, direction, messageId);
    if (local) return local;

    requireOpen(id);
    const key = `${id}:${direction}:${messageId}`;
    const pending = inFlight.get(key);
    if (pending) return pending;

    const work = deps.store.use(id, async (client, account) => {
      const [zfo, deliveryRaw] = await Promise.all([
        client.downloadSignedMessage(messageId, direction),
        // Best effort: ISDS issues no delivery info for some messages, and the message itself is already here.
        client.downloadSignedDeliveryInfo(messageId).catch(() => null),
      ]);
      const parsed = parseZfo(zfo);
      if (parsed.kind !== "message" || parsed.envelope.id !== messageId) {
        throw new ApiError(502, "data_box_malformed_response", "The data box service did not return the requested message.");
      }
      const delivery = deliveryRaw && deliveryOf(deliveryRaw, messageId) ? deliveryRaw : null;
      const entry: Opened = { key, zfo, parsed, delivery };
      remember(entry);
      if (deps.cache) {
        await deps.cache.upsertEnvelopes(id, account.ownDbId, direction, [parsed.envelope]);
        await deps.cache.putBlob(id, direction, messageId, "zfo", zfo);
        if (delivery) await deps.cache.putBlob(id, direction, messageId, "delivery", delivery);
        const contacts = contactsFromEnvelopes([parsed.envelope], account.ownDbId);
        if (contacts.length > 0) await deps.cache.upsertContacts(id, contacts);
      }
      return entry;
    }).finally(() => {
      if (inFlight.get(key) === work) inFlight.delete(key);
    });

    inFlight.set(key, work);
    return work;
  }

  async function ensureFreshDelivery(id: DataBoxAccountId, direction: Direction, messageId: MessageId, entry: Opened): Promise<ParsedZfo | null> {
    const existing = entry.delivery ? parseDeliveryReceipt(entry.delivery, messageId) : null;
    if (existing && existing.envelope.acceptanceTime !== null) return existing;
    if (openUntil(id) === null) return existing;
    const freshBytes = await deps.store.use(id, (client) => client.downloadSignedDeliveryInfo(messageId)).catch(() => null);
    const fresh = freshBytes ? parseDeliveryReceipt(freshBytes, messageId) : null;
    if (!fresh || !freshBytes) return existing;
    entry.delivery = freshBytes;
    remember(entry);
    if (deps.cache) await deps.cache.putBlob(id, direction, messageId, "delivery", freshBytes);
    return fresh;
  }

  async function syncBatch(storage: DataBoxCache, id: DataBoxAccountId, direction: Direction, days: number) {
    const session = openUntil(id);
    if (session === null) throw closed();
    const mark = await storage.getWatermark(id, direction);
    const resume = mark?.listing?.days === days ? mark.listing : null;
    const listing = resume ?? startListing(mark, days, now());
    const windowStart = listing.startedAt - days * DAY_MS;
    // Only overlapping completed ranges can be joined.
    const oldestDeliveryTs = mark && mark.lastSyncedAt !== null && mark.lastSyncedAt >= windowStart && mark.oldestDeliveryTs !== null
      ? Math.min(windowStart, mark.oldestDeliveryTs)
      : windowStart;
    let recheck = resume ? mark?.recheck ?? null : null;
    const collected: MessageEnvelope[] = [];

    const partial = await deps.store.use(id, async (client, account) => {
      // Only a completed range advances the watermark. An interrupted batch can be replayed safely.
      async function readPages(cursor: SyncCursor, limit: number, waiting?: Set<MessageId>) {
        for (let pageIndex = 0; pageIndex < SYNC_MAX_PAGES; pageIndex += 1) {
          if (openUntil(id) !== session) throw closed();
          const page = await client.listMessages({ direction, from: cursor.from, to: cursor.to, offset: cursor.offset, limit });
          for (const env of page.messages) {
            if (waiting && (!env.id || !waiting.delete(env.id))) continue;
            collected.push(env);
          }
          if (page.nextOffset === null || waiting?.size === 0) return true;
          cursor.offset = page.nextOffset;
        }
        return false;
      }

      // A saved recheck cursor means every page of the ordinary listing is already cached.
      const listed = recheck !== null || await readPages(listing, SYNC_PAGE_SIZE);
      for (const env of collected) {
        const ts = env.deliveryTime ? Date.parse(env.deliveryTime) : NaN;
        if (Number.isFinite(ts) && (listing.newestDeliveryTs === null || ts > listing.newestDeliveryTs)) listing.newestDeliveryTs = ts;
      }
      if (listed && direction === "sent") {
        const seen = new Set(collected.map((env) => env.id));
        const waiting = new Set<MessageId>();
        const listedFrom = Date.parse(listing.from);
        let first = listing.startedAt;
        let last = 0;
        for (const item of await storage.undeliveredSent(id)) {
          if (seen.has(item.id) || item.deliveryTs >= listedFrom) continue;
          waiting.add(item.id);
          first = Math.min(first, item.deliveryTs || oldestDeliveryTs);
          last = Math.max(last, item.deliveryTs || listing.startedAt);
        }
        if (waiting.size > 0) {
          recheck ??= { from: pragueDay(first), to: new Date(last).toISOString(), offset: 0 };
          if (await readPages(recheck, RECHECK_PAGE_SIZE, waiting)) recheck = null;
        } else {
          recheck = null;
        }
      }
      if (collected.length > 0) {
        await storage.upsertEnvelopes(id, account.ownDbId, direction, collected);
        const contacts = contactsFromEnvelopes(collected, account.ownDbId);
        if (contacts.length > 0) await storage.upsertContacts(id, contacts);
      }
      return !listed || recheck !== null;
    });

    const syncedAt = partial ? mark?.lastSyncedAt ?? null : listing.startedAt;
    await storage.setWatermark(id, direction, {
      lastSyncedAt: syncedAt,
      newestDeliveryTs: partial ? mark?.newestDeliveryTs ?? null : listing.newestDeliveryTs,
      oldestDeliveryTs: partial ? mark?.oldestDeliveryTs ?? null : oldestDeliveryTs,
      listing: partial ? listing : null,
      recheck,
    });
    return { syncedCount: collected.length, syncedAt, partial, openUntil: openUntil(id) };
  }

  return {
    /** The native consent for this box and its expiry. Reopening an open box asks again and starts a new period. */
    async open(account: DataBoxAccount, signal?: AbortSignal): Promise<{ openUntil: number }> {
      await confirmSignIn({
        host: deps.host, workspaceId: MAILBOX_SCOPE, account, currentAccount: () => deps.store.get(account.id), signal,
        purpose: "Otevřít poštu této datové schránky v LAWOSS na 15 minut. Seznam zpráv, otevření zprávy i stažení přílohy se během té doby do schránky přihlásí bez dalšího dotazu. Přihlášením se čekající zprávy doručí a začnou běžet jejich lhůty.",
      });
      const until = now() + MAILBOX_SESSION_MS;
      sessions.set(account.id, until);
      return { openUntil: until };
    },
    close(id: DataBoxAccountId) { sessions.delete(id); forget(id); },
    status(id: DataBoxAccountId) { return { openUntil: openUntil(id) }; },
    requireOpen,
    async list(id: DataBoxAccountId, input: { direction: Direction; from?: string; to?: string; offset?: number; limit?: number }) {
      requireOpen(id);
      return deps.store.use(id, async (client, account) => {
        const page = await client.listMessages(input);
        if (deps.cache && page.messages.length > 0) {
          await deps.cache.upsertEnvelopes(id, account.ownDbId, input.direction, page.messages);
          const contacts = contactsFromEnvelopes(page.messages, account.ownDbId);
          if (contacts.length > 0) await deps.cache.upsertContacts(id, contacts);
        }
        return page;
      });
    },
    async listCached(id: DataBoxAccountId, query: CacheQuery) {
      if (!deps.cache) throw new ApiError(500, "data_box_internal", "Mailbox cache is not configured.");
      return deps.cache.queryEnvelopes(id, query);
    },
    async sync(id: DataBoxAccountId, input: { direction: Direction; days: number }) {
      requireOpen(id);
      if (!deps.cache) throw new ApiError(500, "data_box_internal", "Mailbox cache is not configured.");
      const key = `${id}:${input.direction}`;
      if (syncing.has(key)) throw new ApiError(409, "data_box_sync_busy", "This mailbox is already syncing.");
      syncing.add(key);
      try {
        return await syncBatch(deps.cache, id, input.direction, input.days);
      } finally {
        syncing.delete(key);
      }
    },
    async getCachedBytes(id: DataBoxAccountId, direction: Direction, messageId: MessageId): Promise<{ zfo: Uint8Array; delivery: Uint8Array | null } | null> {
      const hit = await tryLocalBytes(id, direction, messageId);
      return hit ? { zfo: hit.zfo, delivery: hit.delivery } : null;
    },
    async detail(id: DataBoxAccountId, direction: Direction, messageId: MessageId): Promise<MailboxDetail> {
      const local = await tryLocalBytes(id, direction, messageId);
      const entry = local ?? await load(id, direction, messageId);
      const { zfo, parsed } = entry;
      // A message just downloaded came with its current receipt; a kept one may have been accepted since.
      const receipt = local ? await ensureFreshDelivery(id, direction, messageId, entry) : entry.delivery ? parseDeliveryReceipt(entry.delivery, messageId) : null;
      return {
        envelope: withReceipt(parsed.envelope, receipt),
        files: parsed.files.map((file, index) => ({
          index, name: file.name, originalName: file.originalName, mimeType: file.mimeType, metaType: file.metaType, size: file.bytes.byteLength,
        })),
        unreadableFiles: parsed.unreadableFiles,
        delivery: receipt ? { events: receipt.events } : null,
        signedSize: zfo.byteLength,
      };
    },
    async attachment(id: DataBoxAccountId, direction: Direction, messageId: MessageId, index: number) {
      const file = (await load(id, direction, messageId)).parsed.files[index];
      if (!file) throw missingFile();
      return file;
    },
    async signedMessage(id: DataBoxAccountId, direction: Direction, messageId: MessageId) {
      return (await load(id, direction, messageId)).zfo;
    },
    async deliveryInfo(id: DataBoxAccountId, direction: Direction, messageId: MessageId) {
      const entry = await load(id, direction, messageId);
      await ensureFreshDelivery(id, direction, messageId, entry);
      if (!entry.delivery) throw new ApiError(404, "data_box_delivery_info_unavailable", "ISDS has no delivery receipt for this message yet.");
      return entry.delivery;
    },
    async deliveryPdf(id: DataBoxAccountId, direction: Direction, messageId: MessageId) {
      const entry = await load(id, direction, messageId);
      const receipt = await ensureFreshDelivery(id, direction, messageId, entry);
      if (!receipt) throw new ApiError(404, "data_box_delivery_info_unavailable", "ISDS has no delivery receipt for this message yet.");
      return renderDeliveryReceiptPdf({ direction, receipt, message: entry.parsed });
    },
  };
}

export type Mailbox = ReturnType<typeof createMailbox>;

function parseDeliveryReceipt(bytes: Uint8Array, messageId: MessageId): ParsedZfo | null {
  try {
    const receipt = parseZfo(bytes);
    return receipt.kind === "delivery_info" && receipt.envelope.id === messageId ? receipt : null;
  } catch (error) {
    if (error instanceof IsdsFailure) return null;
    throw error;
  }
}

function deliveryOf(bytes: Uint8Array, messageId: MessageId): ParsedZfo["events"] | null {
  return parseDeliveryReceipt(bytes, messageId)?.events ?? null;
}
