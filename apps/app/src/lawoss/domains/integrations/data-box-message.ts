import { LegalworkServerError, type LegalworkWorkspaceDirectoryList } from "@/app/lib/legalwork-server";

export type DataBoxMessage = {
  spis: string;
  prijemce: string;
  vec: string;
  prilohy: string[];
  naseCisloJednaci?: string;
  naseSpisovaZnacka?: string;
  vaseCisloJednaci?: string;
  vaseSpisovaZnacka?: string;
  kRukam?: string;
  doVlastnichRukou?: boolean;
  zmocneni?: { zakon: string; rok: string; paragraf?: string; odstavec?: string; pismeno?: string };
  typZpravy?: MessageType;
};

/** Postal data message subtype (dmType): I = initiating, the sender pays the reply; O = that reply; E = paid from credit. */
export const MESSAGE_TYPES = ["I", "O", "E"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

const refusalLabels = {
  data_box_recipient_not_found: "lawoss.datove_schranky.refused_recipient",
  data_box_postal_messages_refused: "lawoss.datove_schranky.refused_postal",
  data_box_too_large: "lawoss.datove_schranky.refused_size",
  data_box_attachment_empty: "lawoss.datove_schranky.refused_attachment",
  data_box_attachment_format: "lawoss.datove_schranky.refused_attachment",
  data_box_attachment_names: "lawoss.datove_schranky.refused_attachment",
  data_box_attachment_link: "lawoss.datove_schranky.refused_changed",
  data_box_attachment_outside: "lawoss.datove_schranky.refused_changed",
  data_box_attachment_missing: "lawoss.datove_schranky.refused_changed",
  data_box_attachment_forbidden: "lawoss.datove_schranky.refused_changed",
  host_decision_stale: "lawoss.datove_schranky.refused_changed",
  data_box_send_denied: "lawoss.datove_schranky.refused_decision",
  data_box_sign_in_denied: "lawoss.datove_schranky.refused_decision",
  host_decision_unavailable: "lawoss.datove_schranky.refused_decision",
} as const;
type RefusalLabel = (typeof refusalLabels)[keyof typeof refusalLabels];
const refusalLabel = (code: string) => Object.entries(refusalLabels).find(([key]) => key === code)?.[1];
export type DataBoxSendResult =
  | { state: "sent"; id: string; recordProblem: boolean }
  | { state: "unknown" }
  | { state: "not-sent"; reason?: RefusalLabel };
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const nullableText = (value: unknown) => value === null || typeof value === "string";

export async function confirmedDataBoxSend(send: () => Promise<unknown>): Promise<DataBoxSendResult> {
  try {
    const receipt = await send();
    const record = object(receipt) ? receipt.record : null;
    if (
      object(receipt) &&
      receipt.state === "sent" &&
      typeof receipt.messageId === "string" &&
      /^[0-9]{1,20}$/.test(receipt.messageId) &&
      object(record) &&
      nullableText(record.note) &&
      nullableText(record.signedCopy) &&
      nullableText(record.problem)
    ) {
      return { state: "sent", id: receipt.messageId, recordProblem: record.problem !== null };
    }
  } catch (error) {
    if (
      error instanceof LegalworkServerError &&
      object(error.details) &&
      error.details.delivery === "not_sent"
    )
      return { state: "not-sent", reason: refusalLabel(error.code) };
  }
  return { state: "unknown" };
}

export function caseAttachmentEntries(
  list: LegalworkWorkspaceDirectoryList,
  matter: string,
  directory: string,
) {
  if (
    list.enforcedWithin !== matter ||
    list.path !== directory ||
    (matter && directory !== matter && !directory.startsWith(matter + "/"))
  )
    throw new Error("case_folder_changed");
  return list.entries.filter(
    (entry) =>
      (entry.kind === "file" || entry.kind === "dir") &&
      Boolean(entry.name) &&
      entry.name !== "." &&
      entry.name !== ".." &&
      !/[\\/:\x00-\x1f]/.test(entry.name) &&
      entry.path === (directory ? directory + "/" : "") + entry.name,
  );
}

/** All attachments of one message: a large-volume data message (VoDZ) carries up to 100 MB. */
export const MESSAGE_LIMIT_BYTES = 100 * 1024 * 1024;
/** Up to this size the message is an ordinary data message (vyhláška č. 194/2009 Sb.); above it, a VoDZ. */
export const ORDINARY_LIMIT_BYTES = 20 * 1024 * 1024;

export type LegalTitleDraft = { zakon: string; rok: string; paragraf: string; odstavec: string; pismeno: string };
export const EMPTY_LEGAL_TITLE: LegalTitleDraft = { zakon: "", rok: "", paragraf: "", odstavec: "", pismeno: "" };

/** The legal basis as the server takes it: nothing when empty, `null` when only partly filled. */
export function legalTitle(draft: LegalTitleDraft): DataBoxMessage["zmocneni"] | null {
  const value: LegalTitleDraft = {
    zakon: draft.zakon.trim(), rok: draft.rok.trim(), paragraf: draft.paragraf.trim(), odstavec: draft.odstavec.trim(), pismeno: draft.pismeno.trim(),
  };
  if (!Object.values(value).some(Boolean)) return undefined;
  if (!/^\d{1,4}$/.test(value.zakon) || !/^\d{4}$/.test(value.rok)) return null;
  return {
    zakon: value.zakon, rok: value.rok,
    ...(value.paragraf ? { paragraf: value.paragraf } : {}), ...(value.odstavec ? { odstavec: value.odstavec } : {}), ...(value.pismeno ? { pismeno: value.pismeno } : {}),
  };
}

/** Which reference number a postal message type still lacks, if any. */
export function missingReference(type: MessageType | "", refs: { naseCisloJednaci?: string; vaseCisloJednaci?: string }): "I" | "O" | null {
  if (type === "I" && !refs.naseCisloJednaci?.trim()) return "I";
  if (type === "O" && !refs.vaseCisloJednaci?.trim()) return "O";
  return null;
}

/** One selected case file. The first one is the main document (podání); ISDS sends the rest as attachments. */
export type SelectedFile = { path: string; size: number | null };

export function moveFile(files: readonly SelectedFile[], index: number, delta: -1 | 1): SelectedFile[] {
  const target = index + delta;
  if (index < 0 || index >= files.length || target < 0 || target >= files.length) return [...files];
  const next = [...files];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export function totalSize(files: readonly SelectedFile[]): { bytes: number; complete: boolean } {
  return { bytes: files.reduce((sum, file) => sum + (file.size ?? 0), 0), complete: files.every((file) => file.size !== null) };
}

export function formatSize(bytes: number, locale: string): string {
  const units = ["B", "kB", "MB"] as const;
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 0 ? 0 : 1 }).format(value)} ${units[unit]}`;
}

export type PreviewKind = "pdf" | "image" | "text" | "none";
const IMAGE_TYPES: Readonly<Record<string, string>> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff" };
const MIME_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"]);
export function previewKind(path: string, mimeType?: string | null): { kind: PreviewKind; type: string } {
  const extension = path.includes(".") ? (path.split(".").pop()?.toLowerCase() ?? "") : "";
  if (extension === "pdf") return { kind: "pdf", type: "application/pdf" };
  if (IMAGE_TYPES[extension] && extension !== "tif" && extension !== "tiff") return { kind: "image", type: IMAGE_TYPES[extension] };
  if (["txt", "xml", "isdoc", "csv"].includes(extension)) return { kind: "text", type: "text/plain" };
  const normalized = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "application/pdf") return { kind: "pdf", type: "application/pdf" };
  if (MIME_IMAGE_TYPES.has(normalized)) return { kind: "image", type: normalized === "image/jpg" ? "image/jpeg" : normalized };
  if (normalized.startsWith("text/") || normalized === "application/xml" || normalized === "application/isdoc+xml") {
    return { kind: "text", type: "text/plain" };
  }
  return { kind: "none", type: "" };
}

/** What the lawyer typed, as the server's search query: an IČO, a data box ID or a name. */
export function recipientQuery(text: string): { ic: string } | { dbId: string } | { nazev: string } | null {
  const value = text.trim();
  if (/^\d{1,8}$/.test(value)) return { ic: value };
  if (/^[a-z0-9]{7}$/i.test(value) && /[a-z]/i.test(value)) return { dbId: value.toLowerCase() };
  return value.length >= 3 && value.length <= 200 ? { nazev: value } : null;
}

export type SearchScope = "ALL" | "OVM" | "PO" | "PFO" | "FO";
/** Live ISDSSearch3 query supporting 2+ character full-text, IČO, ID and scope filter. */
export function liveSearchQuery(text: string, scope: SearchScope = "ALL"): { dbId?: string; ic?: string; q?: string; typ?: SearchScope } | null {
  const value = text.trim();
  const scopePart = scope !== "ALL" ? { typ: scope } : {};
  if (/^[a-z0-9]{7}$/i.test(value) && /[a-z]/i.test(value)) return { dbId: value.toLowerCase(), ...scopePart };
  if (/^\d{2,8}$/.test(value)) return { ic: value, ...scopePart };
  if (value.length >= 2 && value.length <= 200) return { q: value, ...scopePart };
  return null;
}

export type FoundBox = {
  id: string;
  name: string | null;
  ic: string | null;
  address: string | null;
  publicAuthority: boolean | null;
  type?: string | null;
};

export function parseFoundBoxes(value: unknown): { boxes: FoundBox[]; truncated: boolean } {
  if (!object(value) || !Array.isArray(value.boxes)) throw new Error("Unexpected data box search answer");
  const text = (item: unknown) => (typeof item === "string" && item !== "" ? item : null);
  const boxes = value.boxes.flatMap((box): FoundBox[] => {
    if (!object(box) || typeof box.id !== "string" || !/^[a-z0-9]{7}$/.test(box.id)) return [];
    const boxType = text(box.type);
    return [{
      id: box.id,
      name: typeof box.name === "string" ? box.name : null,
      ic: typeof box.ic === "string" ? box.ic : null,
      address: typeof box.address === "string" ? box.address : null,
      publicAuthority: typeof box.publicAuthority === "boolean" ? box.publicAuthority : null,
      ...(boxType ? { type: boxType } : {}),
    }];
  });
  return { boxes, truncated: value.truncated === true };
}
