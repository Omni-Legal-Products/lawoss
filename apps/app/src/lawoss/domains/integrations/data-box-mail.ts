/**
 * LAWOSS: pošta datovej schránky v appke, bez Reactu. Odpovede servera (`/lawoss/datove-schranky/:box/posta`) sa tu
 * zúžia na polia, ktoré stránka ukazuje; odpoveď na správu sa tu predvyplní podľa obálky.
 */
import type { DataBoxEnvelopeFields, DataBoxLegalTitle } from "@legalwork/types/data-box-mail";
import type { MessageType } from "./data-box-message";

export type Direction = "prijate" | "odeslane";
export type ProcessState = "nevyrizeno" | "vyrizuje-se" | "vyrizeno";
export type LocalState = { read: boolean; process: ProcessState };

export type MailEnvelope = DataBoxEnvelopeFields & {
  id: string;
  senderBoxId: string | null;
  recipientBoxId: string | null;
};
export type MailImportRef = { workspaceId: string; matterPath: string; inputId: string };
export type MailRow = MailEnvelope & {
  local: LocalState;
  hasZfo?: boolean;
  hasDelivery?: boolean;
  imported?: MailImportRef | null;
};
export type MailCacheCounts = { total: number; unread: number; openProcess: number; unimported: number };
export type MailCachePage = {
  messages: MailRow[];
  total: number;
  nextOffset: number | null;
  syncedAt: number | null;
  partial: boolean;
  openUntil: number | null;
  counts: MailCacheCounts;
};
export type MailContact = {
  id: string;
  name: string | null;
  ic: string | null;
  type: string | null;
  address: string | null;
  publicAuthority: boolean | null;
};
export type MailSyncResult = { syncedCount: number; syncedAt: number | null; partial: boolean; openUntil: number | null };
export type MailFile = { index: number; name: string; mimeType: string | null; metaType: string | null; size: number };
export type MailDetail = {
  envelope: MailEnvelope;
  files: MailFile[];
  unreadableFiles: string[];
  events: { time: string | null; description: string | null }[] | null;
  local: LocalState;
};

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
const flag = (value: unknown) => (typeof value === "boolean" ? value : null);
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const PROCESS: readonly ProcessState[] = ["nevyrizeno", "vyrizuje-se", "vyrizeno"];

export function parseLocal(value: unknown): LocalState {
  if (!record(value)) return { read: false, process: "nevyrizeno" };
  const process = PROCESS.find((state) => state === value.process) ?? "nevyrizeno";
  return { read: value.read === true, process };
}

function legalTitle(value: unknown): DataBoxLegalTitle | null {
  if (!record(value)) return null;
  return { law: text(value.law), year: text(value.year), sect: text(value.sect), par: text(value.par), point: text(value.point) };
}

export function parseEnvelope(value: unknown): MailEnvelope | null {
  if (!record(value) || typeof value.id !== "string" || !/^\d{1,20}$/.test(value.id)) return null;
  return {
    id: value.id, annotation: text(value.annotation),
    senderName: text(value.senderName), senderBoxId: text(value.senderBoxId), senderAddress: text(value.senderAddress), senderType: count(value.senderType),
    recipientName: text(value.recipientName), recipientBoxId: text(value.recipientBoxId), recipientAddress: text(value.recipientAddress),
    senderRefNumber: text(value.senderRefNumber), senderIdent: text(value.senderIdent),
    recipientRefNumber: text(value.recipientRefNumber), recipientIdent: text(value.recipientIdent),
    toHands: text(value.toHands), personalDelivery: flag(value.personalDelivery), allowSubstDelivery: flag(value.allowSubstDelivery),
    legalTitle: legalTitle(value.legalTitle),
    deliveryTime: text(value.deliveryTime), acceptanceTime: text(value.acceptanceTime),
    status: count(value.status), statusText: text(value.statusText), messageType: text(value.messageType),
    largeVolume: value.largeVolume === true, attachmentSizeKb: count(value.attachmentSizeKb),
  };
}

function parseImportRef(value: unknown): MailImportRef | null {
  if (!record(value)) return null;
  const workspaceId = text(value.workspaceId), inputId = text(value.inputId);
  const matterPath = typeof value.matterPath === "string" ? value.matterPath : null;
  return workspaceId && matterPath !== null && inputId ? { workspaceId, matterPath, inputId } : null;
}

export function parseMailPage(value: unknown): { messages: MailRow[]; nextOffset: number | null } {
  if (!record(value) || !Array.isArray(value.messages)) throw new Error("Unexpected mailbox list");
  const messages = value.messages.flatMap((item): MailRow[] => {
    const envelope = parseEnvelope(item);
    if (!envelope || !record(item)) return [];
    const imported = parseImportRef(item.imported);
    return [{
      ...envelope,
      local: parseLocal(item.local),
      ...(typeof item.hasZfo === "boolean" ? { hasZfo: item.hasZfo } : {}),
      ...(typeof item.hasDelivery === "boolean" ? { hasDelivery: item.hasDelivery } : {}),
      ...(item.imported === null || imported ? { imported } : {}),
    }];
  });
  return { messages, nextOffset: count(value.nextOffset) };
}

export function parseCachedMailPage(value: unknown): MailCachePage {
  const base = parseMailPage(value);
  const rawCounts = record(value) && record(value.counts) ? value.counts : null;
  return {
    ...base,
    total: (record(value) ? count(value.total) : null) ?? base.messages.length,
    syncedAt: record(value) ? count(value.syncedAt) : null,
    partial: record(value) && value.partial === true,
    openUntil: record(value) ? count(value.openUntil) : null,
    counts: {
      total: (rawCounts ? count(rawCounts.total) : null) ?? base.messages.length,
      unread: (rawCounts ? count(rawCounts.unread) : null) ?? 0,
      openProcess: (rawCounts ? count(rawCounts.openProcess) : null) ?? 0,
      unimported: (rawCounts ? count(rawCounts.unimported) : null) ?? 0,
    },
  };
}

export function parseContacts(value: unknown): MailContact[] {
  if (!record(value) || !Array.isArray(value.contacts)) return [];
  return value.contacts.flatMap((item): MailContact[] => {
    if (!record(item) || typeof item.id !== "string" || !/^[a-z0-9]{7}$/.test(item.id)) return [];
    return [{
      id: item.id,
      name: text(item.name),
      ic: text(item.ic),
      type: text(item.type),
      address: text(item.address),
      publicAuthority: flag(item.publicAuthority),
    }];
  });
}

export function parseSyncResult(value: unknown): MailSyncResult | null {
  if (!record(value)) return null;
  const syncedCount = count(value.syncedCount), syncedAt = count(value.syncedAt);
  const partial = value.partial === true;
  if (syncedCount === null || (syncedAt === null && !partial)) return null;
  return { syncedCount, syncedAt, partial, openUntil: count(value.openUntil) };
}

export function parseMailDetail(value: unknown): MailDetail {
  const envelope = record(value) ? parseEnvelope(value.envelope) : null;
  if (!record(value) || !envelope || !Array.isArray(value.files)) throw new Error("Unexpected mailbox message");
  const files = value.files.flatMap((file): MailFile[] => record(file) && typeof file.index === "number" && typeof file.name === "string" && typeof file.size === "number"
    ? [{ index: file.index, name: file.name, mimeType: text(file.mimeType), metaType: text(file.metaType), size: file.size }] : []);
  const delivery = record(value.delivery) && Array.isArray(value.delivery.events) ? value.delivery.events : null;
  return {
    envelope, files,
    unreadableFiles: Array.isArray(value.unreadableFiles) ? value.unreadableFiles.filter((name): name is string => typeof name === "string") : [],
    events: delivery ? delivery.flatMap((event) => record(event) ? [{ time: text(event.time), description: text(event.description) }] : []) : null,
    local: parseLocal(value.local),
  };
}

export const parseOpenUntil = (value: unknown): number | null => (record(value) ? count(value.openUntil) : null);

/** Mailbox API paths for one box; every value from the server or the URL is encoded. */
export const mailPaths = (box: string) => {
  const encodedBox = encodeURIComponent(box);
  const base = `/${encodedBox}/posta`;
  const message = (id: string) => `${base}/zpravy/${encodeURIComponent(id)}`;
  const query = (direction: Direction) => `?smer=${direction}`;
  return {
    session: base,
    sync: `${base}/sync`,
    clearCache: `${base}/cache`,
    contacts: (q: string, limit = 20) => `/${encodedBox}/kontakty?${new URLSearchParams({ q, limit: String(limit) })}`,
    cache: (params: {
      smer: Direction;
      dny?: number;
      q?: string;
      neprectene?: boolean;
      vyrizeni?: ProcessState;
      nezarazene?: boolean;
      vodz?: boolean;
      offset?: number;
      limit?: number;
    }) => {
      const search = new URLSearchParams({ smer: params.smer, offset: String(params.offset ?? 0), limit: String(params.limit ?? 100) });
      if (params.dny !== undefined) search.set("dny", String(params.dny));
      if (params.q?.trim()) search.set("q", params.q.trim());
      if (params.neprectene) search.set("neprectene", "1");
      if (params.vyrizeni) search.set("vyrizeni", params.vyrizeni);
      if (params.nezarazene) search.set("nezarazene", "1");
      if (params.vodz) search.set("vodz", "1");
      return `${base}/cache?${search}`;
    },
    list: (direction: Direction, range: { od?: string; do?: string }, offset: number) =>
      `${base}/zpravy?${new URLSearchParams({ smer: direction, offset: String(offset), limit: "50", ...(range.od ? { od: range.od } : {}), ...(range.do ? { do: range.do } : {}) })}`,
    detail: (id: string, direction: Direction) => message(id) + query(direction),
    attachment: (id: string, direction: Direction, index: number) => `${message(id)}/prilohy/${index}${query(direction)}`,
    signed: (id: string, direction: Direction) => `${message(id)}/zfo${query(direction)}`,
    delivery: (id: string, direction: Direction) => `${message(id)}/dorucenka${query(direction)}`,
    deliveryPdf: (id: string, direction: Direction) => `${message(id)}/dorucenka.pdf${query(direction)}`,
    state: (id: string, direction: Direction) => `${message(id)}/stav`,
    import: (id: string, direction: Direction) => `${message(id)}/import`,
    prepareForward: (id: string) => `${message(id)}/preposlat-priprava`,
  };
};

/** The period presets of the list; ISDS keeps messages 90 days unless the box has a vault. */
export const PERIODS = [7, 30, 90] as const;
export function periodRange(days: (typeof PERIODS)[number], today: Date): { od: string } {
  const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - days));
  return { od: from.toISOString().slice(0, 10) };
}

/** Quick filter: subject, the other party, its box ID and the reference numbers, ignoring case and diacritics. */
export function matchesFilter(row: MailEnvelope, query: string): boolean {
  const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const needle = fold(query.trim());
  if (!needle) return true;
  return [row.id, row.annotation, row.senderName, row.senderBoxId, row.recipientName, row.recipientBoxId,
    row.senderRefNumber, row.senderIdent, row.recipientRefNumber, row.recipientIdent]
    .some((value) => value !== null && fold(value).includes(needle));
}

/** dmSenderType as the lawyer reads it; unknown codes stay as their number. */
const SENDER_TYPE_ENTRIES = [
  [10, "lawoss.datove_schranky.box_type_ovm"],
  [20, "lawoss.datove_schranky.box_type_po"],
  [30, "lawoss.datove_schranky.box_type_pfo"],
  [40, "lawoss.datove_schranky.box_type_fo"],
] as const;
const SENDER_TYPE_KEYS: ReadonlyMap<number, (typeof SENDER_TYPE_ENTRIES)[number][1]> = new Map(SENDER_TYPE_ENTRIES);
export const senderTypeKey = (type: number | null) => (type === null ? null : SENDER_TYPE_KEYS.get(type) ?? null);

/** dmType of a message: public (none / V), the postal subtypes, and the initiating message whose reply is prepaid. */
const MESSAGE_TYPE_ENTRIES = [
  ["V", "lawoss.datove_schranky.type_public"],
  ["K", "lawoss.datove_schranky.type_postal"],
  ["I", "lawoss.datove_schranky.type_initiating"],
  ["A", "lawoss.datove_schranky.type_initiating"],
  ["O", "lawoss.datove_schranky.type_reply"],
  ["Y", "lawoss.datove_schranky.type_initiating_used"],
  ["B", "lawoss.datove_schranky.type_initiating_used"],
  ["X", "lawoss.datove_schranky.type_initiating_expired"],
  ["C", "lawoss.datove_schranky.type_initiating_expired"],
  ["E", "lawoss.datove_schranky.type_credit"],
  ["G", "lawoss.datove_schranky.type_subsidised"],
  ["Z", "lawoss.datove_schranky.type_subsidised"],
  ["D", "lawoss.datove_schranky.type_subsidised"],
] as const;
const MESSAGE_TYPE_KEYS: ReadonlyMap<string, (typeof MESSAGE_TYPE_ENTRIES)[number][1]> = new Map(MESSAGE_TYPE_ENTRIES);
export const messageTypeKey = (type: string | null) => MESSAGE_TYPE_KEYS.get(type ?? "V") ?? null;

/** „§ 42 odst. 1 písm. a) zákona č. 99/1963 Sb.“; null when the message names no legal basis. */
export function legalTitleText(title: DataBoxLegalTitle | null): string | null {
  if (!title || (!title.law && !title.sect)) return null;
  return [title.sect && `§ ${title.sect}`, title.par && `odst. ${title.par}`, title.point && `písm. ${title.point}`,
    title.law && `zákona č. ${title.law}${title.year ? `/${title.year}` : ""} Sb.`].filter(Boolean).join(" ");
}

export type ReplyDraft = {
  recipient: string;
  subject: string;
  refs: { naseCisloJednaci?: string; naseSpisovaZnacka?: string; vaseCisloJednaci?: string; vaseSpisovaZnacka?: string };
  messageType?: MessageType;
};

/**
 * Reply to a received message: back to its sender, „Re:“ once, and the references swapped (their numbers become
 * „Vaše“, ours stay „Naše“). An initiating postal message (I, A) offers the prepaid reply (O), which ISDS ties to
 * the initiator's number in „Vaše číslo jednací“.
 */
export function replyDraft(message: MailEnvelope): ReplyDraft | null {
  if (!message.senderBoxId) return null;
  const subject = message.annotation ?? "";
  const refs: ReplyDraft["refs"] = {};
  if (message.senderRefNumber) refs.vaseCisloJednaci = message.senderRefNumber;
  if (message.senderIdent) refs.vaseSpisovaZnacka = message.senderIdent;
  if (message.recipientRefNumber) refs.naseCisloJednaci = message.recipientRefNumber;
  if (message.recipientIdent) refs.naseSpisovaZnacka = message.recipientIdent;
  return {
    recipient: message.senderBoxId,
    subject: (/^re:/i.test(subject) ? subject : `Re: ${subject}`).slice(0, 255),
    refs,
    ...(message.messageType === "I" || message.messageType === "A" ? { messageType: "O" as const } : {}),
  };
}

/**
 * Forward a received or sent message: keeps annotation with a single „Fwd:“ prefix (up to ISDS 255-char limit).
 */
export function forwardDraft(message: MailEnvelope): { subject: string } {
  const clean = message.annotation?.trim() ?? "";
  if (!clean) return { subject: "" };
  const prefixed = /^(fwd|fw|přeposláno|preposlano)\s*:/i.test(clean) ? clean : `Fwd: ${clean}`;
  return { subject: prefixed.slice(0, 255) };
}

export function formatTime(value: string | null, locale: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Prague" }).format(date);
}

/** Navrhne bezpečný název nového případu z předmětu, případně odesílatele a č. j. zprávy. */
export function suggestMatterTitle(envelope: Pick<MailEnvelope, "annotation" | "senderRefNumber" | "senderName" | "id">): string {
  const raw = envelope.annotation?.trim()
    || [envelope.senderName, envelope.senderRefNumber].filter((item): item is string => Boolean(item?.trim())).join(" ")
    || `Datová zpráva ${envelope.id}`;
  const cleaned = raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || `Datová zpráva ${envelope.id}`).slice(0, 80).trim();
}

/** Vytvoří relativní cestu případu uvnitř složky klienta (prázdný řetězec pro kořen klienta). */
export function relativeMatterPath(clientRoot: string, matterRoot: string): string | null {
  const normalize = (value: string) => value.replace(/\\+/g, "/").replace(/\/+$/, "").normalize("NFC");
  const base = normalize(clientRoot);
  const target = normalize(matterRoot);
  if (!base || !target) return null;
  if (target === base) return "";
  if (target.startsWith(`${base}/`)) return target.slice(base.length + 1);
  return null;
}
