/**
 * LAWOSS: datové schránky (ISDS) – doménový model.
 *
 * Heslo existuje jen v `StoredDataBoxAccount` (šifrovaný trezor) a v uzávere klienta ISDS. Verejné projekcie
 * (`DataBoxAccount` pre Nastavenia, `AgentDataBoxAccount` pre agenta) sa skladajú vymenovaním polí, takže nové
 * tajné pole v trezore sa do odpovede samo nedostane.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { isdsDay } from "./day.js";
import { hasUnsafeText, parseDataBoxId, parseMessageId, type DataBoxId, type IsdsFailureDetail, type MessageId } from "./isds-runtime.js";

declare const accountIdBrand: unique symbol;
export type DataBoxAccountId = string & { readonly [accountIdBrand]: true };

const ACCOUNT_ID = /^ds-[0-9a-f]{12}$/;
export function parseAccountId(value: string): DataBoxAccountId | null {
  return isAccountId(value) ? value : null;
}
function isAccountId(value: string): value is DataBoxAccountId {
  return ACCOUNT_ID.test(value);
}

/** A string that must parse into a branded identifier; the brand exists only after this boundary. */
function branded<T extends string>(parse: (value: string) => T | null, what: string) {
  return z.string().max(64).transform((value, context): T => {
    const parsed = parse(value);
    if (parsed !== null) return parsed;
    context.addIssue({ code: "custom", message: `Invalid ${what}` });
    return z.NEVER;
  });
}

export const accountIdSchema = branded(parseAccountId, "data box account id");
export const dataBoxIdSchema = branded(parseDataBoxId, "data box id");
export const messageIdSchema = branded(parseMessageId, "message id");
export const environmentSchema = z.enum(["production", "test"]);
export type DataBoxEnvironment = z.infer<typeof environmentSchema>;

/**
 * Alpha builds (version `X.Y.Z-alpha.N.gSHA`, stamped by scripts/release/apply-version.mjs) reach only the czebox test
 * environment: alpha testers work with synthetic data, and signing in to a production box delivers its messages.
 */
export function environmentsFor(version: string): readonly DataBoxEnvironment[] {
  return /-alpha\./.test(version) ? ["test"] : ["production", "test"];
}

/** `rejected`: ISDS refused the saved credentials; `password_expired`: the 90-day password ran out. */
export const credentialStateSchema = z.enum(["ok", "password_expired", "rejected"]);
export type CredentialState = z.infer<typeof credentialStateSchema>;

export const storedAccountSchema = z.strictObject({
  id: accountIdSchema,
  label: z.string().min(1).max(80),
  environment: environmentSchema,
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
  ownDbId: dataBoxIdSchema,
  ownName: z.string().max(300).nullable(),
  allowSend: z.boolean(),
  passwordSavedAt: z.iso.datetime(),
  passwordRevision: z.number().int().nonnegative().default(0),
  credentialState: credentialStateSchema,
});
export type StoredDataBoxAccount = z.output<typeof storedAccountSchema>;

export const MAX_ACCOUNTS = 20;
export const vaultRecordSchema = z.strictObject({ version: z.literal(1), accounts: z.array(storedAccountSchema).max(MAX_ACCOUNTS) });
export type DataBoxVaultRecord = z.output<typeof vaultRecordSchema>;

export type DataBoxAccount = Omit<StoredDataBoxAccount, "password" | "passwordRevision">;
export type AgentDataBoxAccount = Omit<DataBoxAccount, "username" | "passwordSavedAt">;

export function publicAccount(stored: StoredDataBoxAccount): DataBoxAccount {
  return {
    id: stored.id, label: stored.label, environment: stored.environment, username: stored.username, ownDbId: stored.ownDbId,
    ownName: stored.ownName, allowSend: stored.allowSend, passwordSavedAt: stored.passwordSavedAt, credentialState: stored.credentialState,
  };
}

export function agentAccount(account: DataBoxAccount): AgentDataBoxAccount {
  return {
    id: account.id, label: account.label, environment: account.environment, ownDbId: account.ownDbId, ownName: account.ownName,
    allowSend: account.allowSend, credentialState: account.credentialState,
  };
}

const label = z.string().trim().min(1).max(80);
export const addAccountSchema = z.strictObject({
  label, environment: environmentSchema, username: z.string().trim().min(1).max(128), password: z.string().min(1).max(256),
});
export type AddAccountInput = z.output<typeof addAccountSchema>;

export const updateAccountSchema = z.strictObject({
  label: label.optional(), allowSend: z.boolean().optional(), password: z.string().min(1).max(256).optional(),
}).refine((patch) => Object.values(patch).some((value) => value !== undefined), { message: "Nothing to change" });
export type UpdateAccountInput = z.output<typeof updateAccountSchema>;

export const listMessagesQuerySchema = z.strictObject({
  smer: z.enum(["prijate", "odeslane"]).default("prijate"),
  od: isdsDay.optional(),
  do: isdsDay.optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const cacheQuerySchema = z.strictObject({
  smer: z.enum(["prijate", "odeslane"]).default("prijate"),
  dny: z.coerce.number().int().min(0).max(3650).optional(),
  q: z.string().max(200).optional(),
  neprectene: z.enum(["1", "true"]).optional(),
  vyrizeni: z.enum(["nevyrizeno", "vyrizuje-se", "vyrizeno"]).optional(),
  nezarazene: z.enum(["1", "true"]).optional(),
  vodz: z.enum(["1", "true"]).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const syncBodySchema = z.strictObject({
  smer: z.enum(["prijate", "odeslane"]).default("prijate"),
  dny: z.coerce.number().int().min(1).max(365).default(30),
});

export const contactsQuerySchema = z.strictObject({
  q: z.string().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const directoryQuerySchema = z.strictObject({
  q: z.string().trim().min(2).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(15),
});

export const directionQuerySchema = z.strictObject({ smer: z.enum(["prijate", "odeslane"]).default("prijate") });
export const attachmentIndexSchema = z.coerce.number().int().min(0).max(10_000);
export const mailboxStateBodySchema = z.strictObject({
  precteno: z.boolean().optional(),
  vyrizeni: z.enum(["nevyrizeno", "vyrizuje-se", "vyrizeno"]).optional(),
}).refine((body) => body.precteno !== undefined || body.vyrizeni !== undefined, { message: "Nothing to change" });
export const mailboxImportBodySchema = z.strictObject({
  workspaceId: z.string().min(1).max(256),
  spis: z.string().max(4096),
  smer: z.enum(["prijate", "odeslane"]).default("prijate"),
});

export const searchScopeSchema = z.enum(["ALL", "OVM", "PO", "PFO", "FO"]);
export const findQuerySchema = z.strictObject({
  dbId: dataBoxIdSchema.optional(),
  ic: z.string().regex(/^\d{1,8}$/).optional(),
  nazev: z.string().trim().min(2).max(200).optional(),
  q: z.string().trim().min(2).max(200).optional(),
  typ: searchScopeSchema.optional(),
}).refine((query) => query.dbId !== undefined || query.ic !== undefined || query.nazev !== undefined || query.q !== undefined, {
  message: "Give dbId, ic, nazev or q",
});

const matterPath = z.string().max(4096);
export const importBodySchema = z.strictObject({ spis: matterPath, smer: z.enum(["prijate", "odeslane"]).default("prijate") });

/** Text shown in the native dialog and sent as is: one line, no characters that reorder or split it. */
const singleLine = (max: number) => z.string().trim().min(1).max(max).refine((value) => !hasUnsafeText(value), { message: "Control or bidi characters" });
const reference = singleLine(50).optional();
export const sendBodySchema = z.strictObject({
  spis: matterPath,
  prijemce: dataBoxIdSchema,
  vec: singleLine(255),
  prilohy: z.array(z.string().min(1).max(4096)).min(1).max(50),
  naseCisloJednaci: reference,
  naseSpisovaZnacka: reference,
  vaseCisloJednaci: reference,
  vaseSpisovaZnacka: reference,
  kRukam: reference,
  doVlastnichRukou: z.boolean().default(false),
  /** Zmocnění: the legal basis the sender relies on (dmLegalTitle*), e.g. § 42 odst. 1 písm. a) zákona č. 99/1963 Sb. */
  zmocneni: z.strictObject({
    zakon: z.string().regex(/^\d{1,4}$/), rok: z.string().regex(/^\d{4}$/),
    paragraf: singleLine(10).optional(), odstavec: singleLine(10).optional(), pismeno: singleLine(10).optional(),
  }).optional(),
  /** Postal data message subtype: I = initiating, the sender pays the reply; O = that reply; E = pay from credit. */
  typZpravy: z.enum(["I", "O", "E"]).optional(),
}).refine((body) => body.typZpravy !== "I" || body.naseCisloJednaci, { message: "An initiating postal message needs Naše č. j.", path: ["naseCisloJednaci"] })
  .refine((body) => body.typZpravy !== "O" || body.vaseCisloJednaci, { message: "A reply needs Vaše č. j. of the initiating message", path: ["vaseCisloJednaci"] });
export type SendBody = z.output<typeof sendBodySchema>;

export const draftIdSchema = z.string().regex(/^dr-[a-zA-Z0-9_-]{4,80}$/);
export const draftListQuerySchema = z.strictObject({
  workspaceId: z.string().max(256).optional(),
  spis: z.string().max(4096).optional(),
});
export const saveDraftBodySchema = z.strictObject({
  id: draftIdSchema,
  workspaceId: z.string().min(1).max(256),
  matterPath: z.string().max(4096),
  matterTitle: z.string().max(512),
  sender: z.string().max(128),
  recipient: z.string().max(200),
  pickedRecipient: z.strictObject({
    id: z.string().max(32),
    name: z.string().max(512).nullable(),
    ic: z.string().max(32).nullable(),
    type: z.string().max(32).nullable().optional(),
    address: z.string().max(1024).nullable(),
    publicAuthority: z.boolean().nullable(),
  }).nullable(),
  subject: z.string().max(255),
  files: z.array(z.strictObject({ path: z.string().min(1).max(4096), size: z.number().int().min(0).nullable() })).max(50),
  refs: z.record(z.string().max(64), z.string().max(50)),
  personal: z.boolean(),
  title: z.strictObject({
    zakon: z.string().max(16),
    rok: z.string().max(16),
    paragraf: z.string().max(32),
    odstavec: z.string().max(32),
    pismeno: z.string().max(32),
  }),
  messageType: z.enum(["", "I", "O", "E"]),
  replyToMessageId: z.string().max(64).nullable().optional(),
});
export type DataBoxDraftInput = z.output<typeof saveDraftBodySchema>;
export type DataBoxDraft = DataBoxDraftInput & { updatedAt: number };

export const DIRECTION = { prijate: "received", odeslane: "sent" } as const;

/** What an import leaves in the matter. `folder` and `register` are relative to the client's folder. */
export type DataBoxImport =
  | { status: "already_imported"; inputId: string; register: string }
  | {
    status: "imported"; inputId: string; register: string; folder: string; messageId: MessageId; files: string[];
    deliveryInfo: "saved" | "unavailable"; unreadableFiles: string[];
  };

/** An attachment as approved: its content is hashed while streaming and read again only after the approval. */
export type PreparedAttachment = { name: string; path: string; mimeType: string; sha256: string; size: number; identity: FileIdentity };

/** Device and inode of the file that was checked, so a later read can prove it opened the same file. */
export type FileIdentity = { dev: number; ino: number };

export type PreparedMessage = {
  matterPath: string;
  accountId: DataBoxAccountId;
  recipient: DataBoxId;
  recipientName: string | null;
  annotation: string;
  references: { senderRefNumber: string | null; senderIdent: string | null; recipientRefNumber: string | null; recipientIdent: string | null; toHands: string | null };
  flags: { personalDelivery: boolean };
  legalTitle: { law: string; year: string; sect: string | null; par: string | null; point: string | null } | null;
  messageType: "I" | "O" | "E" | null;
  attachments: readonly PreparedAttachment[];
};

/** What the native decision is bound to. A changed attachment, recipient or flag gives another hash. */
export function sendBindingHash(message: Omit<PreparedMessage, "attachments" | "recipientName"> & { attachments: readonly Pick<PreparedAttachment, "name" | "sha256">[] }): string {
  const { references: refs } = message;
  return createHash("sha256").update(JSON.stringify([
    "isds.send.v3", message.accountId, message.matterPath, message.recipient, message.annotation,
    [refs.senderRefNumber, refs.senderIdent, refs.recipientRefNumber, refs.recipientIdent, refs.toHands],
    [message.flags.personalDelivery, message.messageType],
    message.legalTitle && [message.legalTitle.law, message.legalTitle.year, message.legalTitle.sect, message.legalTitle.par, message.legalTitle.point],
    message.attachments.map((attachment) => [attachment.name, attachment.sha256]),
  ])).digest("hex");
}

/**
 * Odoslanie ako stavový automat. Z `awaiting_host_decision` vedie do `sending` jediná hrana a `CreateMessage`
 * sa volá len v `sending`, takže bez natívneho „Povoliť“ sa zpráva odoslať nedá.
 */
export const SEND_TRANSITIONS = {
  prepared: ["awaiting_host_decision"],
  awaiting_host_decision: ["denied", "stale", "sending"],
  sending: ["sent", "failed"],
  denied: [],
  stale: [],
  sent: [],
  failed: [],
} as const satisfies Record<string, readonly string[]>;
export type SendPhase = keyof typeof SEND_TRANSITIONS;

/** A legal step only: `to` must be one of the phases `from` leads to, checked by the compiler. */
export function advance<From extends SendPhase>(trail: SendPhase[], from: From, to: (typeof SEND_TRANSITIONS)[From][number]): void {
  if (trail.at(-1) !== from) throw new Error(`Send is in ${trail.at(-1) ?? "no phase"}, not ${from}`);
  trail.push(to);
}

export type SentRecord = { note: string | null; signedCopy: string | null; problem: string | null };

/** `unknown`: the request may have reached ISDS, so the lawyer must check Sent messages before sending again. */
export type SendFailure = { error: IsdsFailureDetail; delivery: "not_sent" | "unknown" };

export type SendOutcome = { trail: SendPhase[] } & (
  | { phase: "denied"; reason: "denied" | "unavailable" }
  | { phase: "stale" }
  | { phase: "sent"; messageId: MessageId; record: SentRecord }
  | ({ phase: "failed" } & SendFailure)
);
