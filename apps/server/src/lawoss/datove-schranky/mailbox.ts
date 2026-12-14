/**
 * LAWOSS: pošta datovej schránky pre advokáta v appke (nie pre agenta). Jeden natívny súhlas otvorí reláciu schránky
 * na 15 minút; v nej zoznam, detail, prílohy a ZFO nepýtajú súhlas znova. Každá požiadavka sa do ISDS prihlási, takže
 * aj počas relácie sa doručujú čakajúce správy; dialóg to hovorí. Nič sa nesynchronizuje na pozadí.
 */
import { ApiError } from "../../errors.js";
import type { HostDecisionPort } from "../host-decision.js";
import { IsdsFailure, parseZfo, type Direction, type MessageEnvelope, type MessageId, type ParsedZfo } from "./isds-runtime.js";
import type { DataBoxAccount, DataBoxAccountId } from "./model.js";
import { confirmSignIn } from "./sign-in.js";
import type { DataBoxStore } from "./store.js";

/** The approval of a mailbox session belongs to the office, not to one client's project. */
export const MAILBOX_SCOPE = "lawoss-datove-schranky";
export const MAILBOX_SESSION_MS = 15 * 60 * 1000;
/** Opened messages kept for their attachments; a larger message is downloaded again on each attachment. */
export const MAILBOX_CACHE_BYTES = 64 * 1024 * 1024;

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

export function createMailbox(deps: { store: DataBoxStore; host: HostDecisionPort; now?: () => number }) {
  const now = deps.now ?? Date.now;
  const sessions = new Map<DataBoxAccountId, number>();
  const cache: Opened[] = [];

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

  async function load(id: DataBoxAccountId, direction: Direction, messageId: MessageId): Promise<Opened> {
    requireOpen(id);
    const key = `${id}:${direction}:${messageId}`;
    const hit = cache.find((item) => item.key === key);
    if (hit) return hit;
    return deps.store.use(id, async (client) => {
      const zfo = await client.downloadSignedMessage(messageId, direction);
      const parsed = parseZfo(zfo);
      if (parsed.kind !== "message" || parsed.envelope.id !== messageId) {
        throw new ApiError(502, "data_box_malformed_response", "The data box service did not return the requested message.");
      }
      // Best effort: ISDS issues no delivery info for some messages, and the message itself is already here.
      const delivery = await client.downloadSignedDeliveryInfo(messageId).catch(() => null);
      const entry: Opened = { key, zfo, parsed, delivery: delivery && deliveryOf(delivery, messageId) ? delivery : null };
      remember(entry);
      return entry;
    });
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
      return deps.store.use(id, (client) => client.listMessages(input));
    },
    async detail(id: DataBoxAccountId, direction: Direction, messageId: MessageId): Promise<MailboxDetail> {
      const { zfo, parsed, delivery } = await load(id, direction, messageId);
      const events = delivery ? deliveryOf(delivery, messageId) : null;
      return {
        envelope: parsed.envelope,
        files: parsed.files.map((file, index) => ({
          index, name: file.name, originalName: file.originalName, mimeType: file.mimeType, metaType: file.metaType, size: file.bytes.byteLength,
        })),
        unreadableFiles: parsed.unreadableFiles,
        delivery: events ? { events } : null,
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
      const { delivery } = await load(id, direction, messageId);
      if (!delivery) throw new ApiError(404, "data_box_delivery_info_unavailable", "ISDS has no delivery receipt for this message yet.");
      return delivery;
    },
  };
}

export type Mailbox = ReturnType<typeof createMailbox>;

function deliveryOf(bytes: Uint8Array, messageId: MessageId): ParsedZfo["events"] | null {
  try {
    const receipt = parseZfo(bytes);
    return receipt.kind === "delivery_info" && receipt.envelope.id === messageId ? receipt.events : null;
  } catch (error) {
    if (error instanceof IsdsFailure) return null;
    throw error;
  }
}
