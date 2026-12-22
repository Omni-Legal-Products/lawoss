import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import { EMPTY_LEGAL_TITLE, type FoundBox, type LegalTitleDraft, type MessageType, type SelectedFile } from "./data-box-message";

export type DataBoxDraftInput = {
  id: string;
  workspaceId: string;
  matterPath: string;
  matterTitle: string;
  sender: string;
  recipient: string;
  pickedRecipient: FoundBox | null;
  subject: string;
  files: SelectedFile[];
  refs: Record<string, string>;
  personal: boolean;
  title: LegalTitleDraft;
  messageType: MessageType | "";
  replyToMessageId?: string | null;
};

export type DataBoxDraft = DataBoxDraftInput & {
  updatedAt: number;
};

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Deterministic encrypted draft ID for a client workspace + matter folder. */
export function draftIdForMatter(workspaceId: string, matterPath: string): string {
  return `dr-m-${fnv1aHex(`${workspaceId}\0${matterPath}`)}`;
}

/** Deterministic encrypted draft ID for a reply to an ISDS message within a matter. */
export function draftIdForReply(workspaceId: string, matterPath: string, messageId: string): string {
  const safeMsg = messageId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "msg";
  return `dr-r-${fnv1aHex(`${workspaceId}\0${matterPath}`)}-${safeMsg}`;
}

/** Deterministic encrypted draft ID for forwarding an ISDS message within a matter or client folder. */
export function draftIdForForward(workspaceId: string, matterPath: string, messageId: string): string {
  const safeMsg = messageId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "msg";
  return `dr-f-${fnv1aHex(`${workspaceId}\0${matterPath}`)}-${safeMsg}`;
}

export function hasDraftContent(draft: {
  recipient: string;
  subject: string;
  files: readonly SelectedFile[];
  refs: Record<string, string | undefined>;
  personal: boolean;
  title: LegalTitleDraft;
  messageType: string;
}): boolean {
  if (draft.recipient.trim()) return true;
  if (draft.subject.trim()) return true;
  if (draft.files.length > 0) return true;
  if (Object.values(draft.refs).some((v) => typeof v === "string" && v.trim().length > 0)) return true;
  if (draft.personal) return true;
  if (Object.values(draft.title).some((v) => v.trim().length > 0)) return true;
  if (draft.messageType) return true;
  return false;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function optStr(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parsePickedRecipient(raw: unknown): FoundBox | null {
  const obj = asObj(raw);
  if (!obj || typeof obj.id !== "string" || !obj.id) return null;
  const type = optStr(obj.type);
  return {
    id: obj.id,
    name: optStr(obj.name),
    ic: optStr(obj.ic),
    ...(type ? { type } : {}),
    address: optStr(obj.address),
    publicAuthority: typeof obj.publicAuthority === "boolean" ? obj.publicAuthority : null,
  };
}

export function parseDataBoxDraft(raw: unknown): DataBoxDraft | null {
  const obj = asObj(raw);
  if (!obj || typeof obj.id !== "string" || !/^dr-[a-zA-Z0-9_-]{4,80}$/.test(obj.id)) return null;
  if (typeof obj.workspaceId !== "string" || !obj.workspaceId) return null;
  if (typeof obj.matterPath !== "string" || typeof obj.matterTitle !== "string") return null;

  const rawFiles = Array.isArray(obj.files) ? obj.files : [];
  const files: SelectedFile[] = rawFiles.flatMap((item) => {
    const f = asObj(item);
    if (!f || typeof f.path !== "string" || !f.path) return [];
    const size = typeof f.size === "number" && Number.isFinite(f.size) && f.size >= 0 ? Math.trunc(f.size) : null;
    return [{ path: f.path, size }];
  });

  const rawRefs = asObj(obj.refs);
  const refs: Record<string, string> = {};
  if (rawRefs) {
    for (const [key, val] of Object.entries(rawRefs)) {
      if (typeof val === "string") refs[key] = val;
    }
  }

  const rawTitle = asObj(obj.title);
  const title: LegalTitleDraft = rawTitle
    ? {
        zakon: str(rawTitle.zakon),
        rok: str(rawTitle.rok),
        paragraf: str(rawTitle.paragraf),
        odstavec: str(rawTitle.odstavec),
        pismeno: str(rawTitle.pismeno),
      }
    : { ...EMPTY_LEGAL_TITLE };

  const messageType = obj.messageType === "I" || obj.messageType === "O" || obj.messageType === "E" ? obj.messageType : "";

  return {
    id: obj.id,
    workspaceId: obj.workspaceId,
    matterPath: obj.matterPath,
    matterTitle: obj.matterTitle,
    sender: str(obj.sender),
    recipient: str(obj.recipient),
    pickedRecipient: parsePickedRecipient(obj.pickedRecipient),
    subject: str(obj.subject),
    files,
    refs,
    personal: obj.personal === true,
    title,
    messageType,
    ...(typeof obj.replyToMessageId === "string" || obj.replyToMessageId === null ? { replyToMessageId: obj.replyToMessageId } : {}),
    updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
  };
}

export function parseDataBoxDraftList(raw: unknown): DataBoxDraft[] {
  const obj = asObj(raw);
  const items = obj && Array.isArray(obj.drafts) ? obj.drafts : [];
  return items.flatMap((item) => {
    const parsed = parseDataBoxDraft(item);
    return parsed ? [parsed] : [];
  });
}

type Request = LegalworkServerClient["lawossDataBoxRequest"];

// A composer can close and reopen before its last write returns. Share the
// write order only within the same connection and draft, across both mounts.
type DraftWrite = {
  input: DataBoxDraftInput | null;
  started: boolean;
  result: Promise<DataBoxDraft | null>;
};
const draftWrites = new WeakMap<Request, Map<string, DraftWrite>>();

export function dataBoxDraftApi(request: Request) {
  const writes = draftWrites.get(request) ?? new Map<string, DraftWrite>();
  draftWrites.set(request, writes);

  function write(id: string, input: DataBoxDraftInput | null): Promise<DataBoxDraft | null> {
    const previous = writes.get(id);
    // At most one save waits behind an active write. A discard or successful
    // send can replace that waiting save, and its deletion runs last.
    if (previous && !previous.started && previous.input) {
      previous.input = input;
      return previous.result;
    }
    async function run() {
      entry.started = true;
      if (entry.input === null) {
        await request("DELETE", `/koncepty/${encodeURIComponent(id)}`);
        return null;
      }
      const res = asObj(await request("POST", "/koncepty", entry.input));
      return parseDataBoxDraft(res?.draft);
    }
    const result = (previous?.result ?? Promise.resolve()).then(run, run);
    const entry: DraftWrite = { input, started: false, result };
    writes.set(id, entry);
    const release = () => { if (writes.get(id) === entry) writes.delete(id); };
    void result.then(release, release);
    return result;
  }

  return {
    async list(filter?: { workspaceId?: string; matterPath?: string }, afterDraftId?: string): Promise<DataBoxDraft[]> {
      if (afterDraftId) await writes.get(afterDraftId)?.result.catch(() => undefined);
      const search = new URLSearchParams();
      if (filter?.workspaceId !== undefined) search.set("workspaceId", filter.workspaceId);
      if (filter?.matterPath !== undefined) search.set("spis", filter.matterPath);
      const qs = search.toString();
      return parseDataBoxDraftList(await request("GET", qs ? `/koncepty?${qs}` : "/koncepty"));
    },
    save: (draft: DataBoxDraftInput) => write(draft.id, draft),
    async remove(id: string): Promise<void> {
      await write(id, null);
    },
  };
}
