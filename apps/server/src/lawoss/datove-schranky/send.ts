/**
 * LAWOSS: odoslanie datovej zprávy. Dve nezávislé podmienky: schránka má zapnuté „Povolit odesílání“ a advokát
 * potvrdil presne túto zprávu v natívnom dialógu hostiteľa (`isds.send`). Karta enginu ani režim YOLO sem
 * nezasahujú: rozhodnutie vydáva len `HostDecisionPort` a viaže sa na hash príjemcu, veci a obsahu príloh.
 *
 * `CreateMessage` sa volá najviac raz. Keď odpoveď nepríde (sieť, nečitateľná odpoveď), zpráva mohla odísť:
 * výsledok to povie (`delivery: "unknown"`) a nič sa neopakuje.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { ApiError } from "../../errors.js";
import { isSensitiveWorkspacePath, resolveWorkspaceFilePath } from "../filesystem-boundary.js";
import { isPathWithin } from "../path-within.js";
import type { HostDecisionPort, HostDecisionReceipt } from "../host-decision.js";
import { confirmSignIn } from "./sign-in.js";
import { isdsApiError } from "./errors.js";
import {
  IsdsFailure, MAX_BIG_MESSAGE_BYTES, MAX_MESSAGE_BYTES, attachmentFormat, safeAttachmentName, type IsdsClient, type IsdsFailureDetail, type MessageId,
  type OutgoingFile,
} from "./isds-runtime.js";
import { line, matterFolder, plain, resolveMatter, shownPath, writeCreateOnly, type Matter } from "./matter.js";
import {
  advance, sendBindingHash, type DataBoxAccount, type PreparedAttachment, type PreparedMessage, type SendBody, type SendFailure,
  type SendOutcome, type SendPhase, type SentRecord,
} from "./model.js";

export const SEND_ACTION = "isds.send";

const refused = (code: string, message: string, status = 400) => new ApiError(status, code, message);

const MAX_ATTACHMENT_ERROR = () => refused("data_box_too_large", "The attachments exceed the 100 MB limit of a large-volume data message.", 413);
const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * The checked location of one attachment: inside the client's folder, not a link, not a credential or app
 * metadata file under its canonical name either, of an allowed type and not empty.
 */
async function locateAttachment(root: string, matterDir: string, child: string): Promise<Omit<PreparedAttachment, "sha256">> {
  if (isSensitiveWorkspacePath(child)) throw refused("data_box_attachment_forbidden", "This file cannot be sent from the app.", 403);
  const path = await resolveWorkspaceFilePath(root, child).catch(() => {
    throw refused("data_box_attachment_outside", "Attachments must be files inside this client's folder.");
  });
  if ((await lstat(resolve(root, child)).catch(() => null))?.isSymbolicLink()) throw refused("data_box_attachment_link", `The attachment ${basename(child)} is a link; choose the file itself.`);
  if (isSensitiveWorkspacePath(relative(await realpath(root), path))) throw refused("data_box_attachment_forbidden", "This file cannot be sent from the app.", 403);
  if (!isPathWithin(matterDir, path)) throw refused("data_box_attachment_outside", "Attachments must belong to the selected case folder.");
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile()) throw refused("data_box_attachment_missing", `The attachment ${basename(child)} is not a file.`, 404);
  const name = safeAttachmentName(basename(path));
  const format = attachmentFormat(name);
  if (!format) throw refused("data_box_attachment_format", `The file type of ${name} cannot be sent in a data message.`);
  if (info.size === 0) throw refused("data_box_attachment_empty", `The attachment ${name} is empty.`);
  return { name, path, mimeType: format.mimeType, size: info.size, identity: { dev: info.dev, ino: info.ino } };
}

/**
 * Reads the file the location check saw: opened without following a link and confirmed by device and inode.
 * `consume` gets each chunk; nothing beyond `limit` bytes is read.
 */
async function readChecked(file: Pick<PreparedAttachment, "path" | "identity">, limit: number, consume: (chunk: Uint8Array) => void): Promise<number> {
  const changed = () => refused("data_box_attachment_missing", `The attachment ${basename(file.path)} changed while it was read.`, 404);
  const handle = await open(file.path, NO_FOLLOW).catch(() => { throw changed(); });
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== file.identity.dev || info.ino !== file.identity.ino) throw changed();
    const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, limit + 1));
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
      if (bytesRead === 0) return total;
      total += bytesRead;
      if (total > limit) throw MAX_ATTACHMENT_ERROR();
      consume(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
}

/** Checks and hashes the attachments without keeping their content. Sizes are checked from metadata first. */
async function prepareAttachments(root: string, matterDir: string, children: readonly string[]): Promise<PreparedAttachment[]> {
  const files = [];
  for (const child of children) files.push(await locateAttachment(root, matterDir, child));
  if (new Set(files.map((file) => file.name.toLowerCase())).size !== files.length) throw refused("data_box_attachment_names", "Two attachments have the same file name.");
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_BIG_MESSAGE_BYTES) throw MAX_ATTACHMENT_ERROR();
  const prepared: PreparedAttachment[] = [];
  let budget = MAX_BIG_MESSAGE_BYTES;
  for (const file of files) {
    const hash = createHash("sha256");
    const size = await readChecked(file, budget, (chunk) => hash.update(chunk));
    budget -= size;
    prepared.push({ ...file, size, sha256: hash.digest("hex") });
  }
  return prepared;
}

/** The approved files, read once after the approval; another file or another hash means the approval is stale. */
async function approvedFiles(matterDir: string, attachments: readonly PreparedAttachment[]): Promise<OutgoingFile[] | null> {
  const files: OutgoingFile[] = [];
  for (const file of attachments) {
    const current = await realpath(file.path).catch(() => null);
    if (!current || !isPathWithin(matterDir, current)) return null;
    const bytes = Buffer.allocUnsafe(file.size);
    let filled = 0;
    const read = await readChecked(file, file.size, (chunk) => { bytes.set(chunk, filled); filled += chunk.byteLength; }).catch(() => -1);
    if (read !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) return null;
    files.push({ name: file.name, mimeType: file.mimeType, bytes });
  }
  return files;
}

async function recipientName(client: IsdsClient, body: SendBody): Promise<string | null> {
  const found = (await client.findDataBox({ dbId: body.prijemce })).find((box) => box.id === body.prijemce);
  if (!found) throw refused("data_box_recipient_not_found", "The recipient's data box was not found.", 404);
  return found.name;
}

const kilobytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} kB`;

const MESSAGE_TYPE_TEXT = {
  I: "iniciační poštovní zpráva (odpověď na ni zaplatíte vy)",
  O: "odpovědní poštovní zpráva (zaplatí ji odesílatel iniciační zprávy)",
  E: "poštovní zpráva placená z kreditu",
} as const;

/** „§ 42 odst. 1 písm. a) zákona č. 99/1963 Sb.“ from the parts the lawyer filled in. */
export function legalTitleText(title: NonNullable<PreparedMessage["legalTitle"]>): string {
  return [title.sect && `§ ${plain(title.sect)}`, title.par && `odst. ${plain(title.par)}`, title.point && `písm. ${plain(title.point)}`,
    `zákona č. ${title.law}/${title.year} Sb.`].filter(Boolean).join(" ");
}

/** The native dialog. Every value passes `plain`, so no field can add a line or reorder the text around it. */
export function decisionText(account: DataBoxAccount, message: PreparedMessage): { summary: string; description: string } {
  const total = message.attachments.reduce((sum, file) => sum + file.size, 0);
  const refs = message.references;
  const optional = (label: string, value: string | null) => value ? [`${label}: ${plain(value)}`] : [];
  return {
    summary: `Odeslat datovou zprávu ze schránky „${plain(account.label)}“ (${account.ownDbId}) do schránky ${message.recipient} – ${plain(message.recipientName)}`,
    description: [
      `Případ: ${plain(message.matterPath)}`,
      `Věc: ${plain(message.annotation)}`,
      ...(account.environment === "test" ? ["Prostředí: testovací (czebox)"] : []),
      ...optional("Naše č. j.", refs.senderRefNumber),
      ...optional("Naše sp. zn.", refs.senderIdent),
      ...optional("Vaše č. j.", refs.recipientRefNumber),
      ...optional("Vaše sp. zn.", refs.recipientIdent),
      ...optional("K rukám", refs.toHands),
      `Do vlastních rukou: ${message.flags.personalDelivery ? "ano" : "ne"}`,
      ...(message.legalTitle ? [`Zmocnění: ${legalTitleText(message.legalTitle)}`] : []),
      ...(message.messageType ? [`Typ zprávy: ${MESSAGE_TYPE_TEXT[message.messageType]}`] : []),
      ...(total > MAX_MESSAGE_BYTES ? ["Velkoobjemová datová zpráva (VoDZ): přílohy se nejdřív nahrají do ISDS, potom se zpráva odešle."] : []),
      `Ověření příjemce se už přihlásilo do schránky „${plain(account.label)}“; přihlášení doručuje zprávy, které v ní čekají.`,
      `Přílohy (${message.attachments.length}, celkem ${kilobytes(total)}): ${message.attachments.map((file) => plain(file.name)).join(", ")}`,
      "Odeslání nelze vzít zpět.",
    ].join("\n"),
  };
}

function sentNote(account: DataBoxAccount, message: PreparedMessage, id: MessageId, at: Date, signedCopy: string | null): string {
  const refs = message.references;
  const optional = (label: string, value: string | null) => value ? [`- **${label}:** ${line(value)}`] : [];
  return [
    "---", "type: data-box-message", `dm_id: ${JSON.stringify(id)}`, "direction: sent", "---", "",
    `# Odeslaná datová zpráva ${id}`, "",
    `- **Odesláno:** ${at.toISOString()}`,
    `- **Ze schránky:** ${line(account.label)} (${account.ownDbId})${account.environment === "test" ? ", testovací prostředí" : ""}`,
    `- **Příjemce:** ${line(message.recipientName)} (${message.recipient})`,
    `- **Věc:** ${line(message.annotation)}`,
    ...optional("Naše číslo jednací", refs.senderRefNumber), ...optional("Naše spisová značka", refs.senderIdent),
    ...optional("Číslo jednací příjemce", refs.recipientRefNumber), ...optional("Spisová značka příjemce", refs.recipientIdent),
    ...optional("K rukám", refs.toHands),
    `- **Do vlastních rukou:** ${message.flags.personalDelivery ? "ano" : "ne"}`,
    ...(message.legalTitle ? [`- **Zmocnění:** ${line(legalTitleText(message.legalTitle))}`] : []),
    ...(message.messageType ? [`- **Typ zprávy:** ${MESSAGE_TYPE_TEXT[message.messageType]}`] : []),
    "- **Schválení:** advokát potvrdil odeslání v nativním dialogu LAWOSS",
    "", "## Přílohy", "",
    ...message.attachments.map((file) => `- \`${file.name}\` — SHA-256 ${file.sha256}`),
    "", signedCopy ? `Podepsaná odeslaná zpráva: \`${signedCopy}\`.` : "Podepsaná odeslaná zpráva zatím nebyla k dispozici, protože ji ISDS ještě nedodal do schránky příjemce. Zůstává v odeslaných zprávách datové schránky; do případu ji uložíte později importem odeslané zprávy.", "",
  ].join("\n");
}

/** Best effort after a successful send: the message is out whether or not the note can be written. */
/**
 * ISDS refuses the signed copy (1229) until it has delivered the message into the recipient's box, which took a few
 * seconds to minutes in a live test. A short wait covers the usual case; later the lawyer imports the sent message.
 */
const SIGNED_COPY_WAITS_MS = [2_000, 4_000, 8_000];

async function signedSentCopy(client: IsdsClient, id: MessageId, wait: (ms: number) => Promise<void>): Promise<Uint8Array | null> {
  for (const delay of [0, ...SIGNED_COPY_WAITS_MS]) {
    if (delay) await wait(delay);
    try { return await client.downloadSignedMessage(id, "sent"); }
    catch (error) { if (!(error instanceof IsdsFailure && error.detail.kind === "not_delivered_yet")) return null; }
  }
  return null;
}

async function recordSent(input: {
  client: IsdsClient; account: DataBoxAccount; root: string; matter: Matter; message: PreparedMessage; id: MessageId; now: Date; wait: (ms: number) => Promise<void>;
}): Promise<SentRecord> {
  const { matter, id } = input;
  try {
    const folder = await matterFolder(input.root, matter, matter.correspondence);
    const stem = `${input.account.environment === "test" ? "DS-TEST" : "DS"}-odeslano-${id}`;
    const zfo = await signedSentCopy(input.client, id, input.wait);
    if (zfo) await writeCreateOnly(join(folder, `${stem}.zfo`), zfo);
    await writeCreateOnly(join(folder, `${stem}.md`), sentNote(input.account, input.message, id, input.now, zfo ? `${stem}.zfo` : null));
    return { note: shownPath(matter, matter.correspondence, `${stem}.md`), signedCopy: zfo ? shownPath(matter, matter.correspondence, `${stem}.zfo`) : null, problem: null };
  } catch {
    return { note: null, signedCopy: null, problem: "The message was sent, but its record could not be saved in the case folder." };
  }
}

/** ISDS answered with a refusal: nothing was sent. No readable answer: it may have been. */
function failureOf(error: unknown): SendFailure {
  const detail: IsdsFailureDetail = error instanceof IsdsFailure ? error.detail : { kind: "network", message: "unknown error" };
  const answered = detail.kind === "auth" || detail.kind === "password_expired" || detail.kind === "not_found" || detail.kind === "isds" || detail.kind === "invalid_input"
    || detail.kind === "postal_messages_refused" || detail.kind === "not_delivered_yet";
  return { error: detail, delivery: answered ? "not_sent" : "unknown" };
}

export type SendDependencies = {
  host: HostDecisionPort;
  client: IsdsClient;
  account: DataBoxAccount;
  /** Re-read when the decision returns: the lawyer may have switched sending off while the dialog was open. */
  currentAccount: () => Promise<DataBoxAccount>;
  workspace: { id: string; path: string };
  now?: () => Date;
  signal?: AbortSignal;
  onDispatch?: () => void;
  /** Test injection for the wait before the signed copy of a sent message is available. */
  wait?: (ms: number) => Promise<void>;
};

export async function sendDataMessage(deps: SendDependencies, body: SendBody): Promise<SendOutcome> {
  const { account, client, workspace } = deps;
  if (!account.allowSend) throw refused("data_box_send_disabled", "Sending is switched off for this data box. The lawyer can allow it in Settings › Integrations.", 403);
  const matter = await resolveMatter(workspace.path, body.spis);
  const envelope = {
    matterPath: matter.dir, accountId: account.id, recipient: body.prijemce, annotation: body.vec,
    references: {
      senderRefNumber: body.naseCisloJednaci ?? null, senderIdent: body.naseSpisovaZnacka ?? null,
      recipientRefNumber: body.vaseCisloJednaci ?? null, recipientIdent: body.vaseSpisovaZnacka ?? null, toHands: body.kRukam ?? null,
    },
    flags: { personalDelivery: body.doVlastnichRukou },
    legalTitle: body.zmocneni ? {
      law: body.zmocneni.zakon, year: body.zmocneni.rok, sect: body.zmocneni.paragraf ?? null, par: body.zmocneni.odstavec ?? null, point: body.zmocneni.pismeno ?? null,
    } : null,
    messageType: body.typZpravy ?? null,
  };
  const attachments = await prepareAttachments(workspace.path, matter.dir, body.prilohy);
  await confirmSignIn({
    ...deps, workspaceId: workspace.id,
    purpose: `Ověřit příjemce ${body.prijemce} pro připravovanou zprávu „${plain(body.vec)}“. Odeslání potvrdíte samostatně.`,
  });
  const message: PreparedMessage = { ...envelope, recipientName: await recipientName(client, body), attachments };
  const bindingHash = sendBindingHash(message);
  const trail: SendPhase[] = ["prepared"];

  advance(trail, "prepared", "awaiting_host_decision");
  const operationId = randomUUID();
  let receipt: HostDecisionReceipt;
  try {
    receipt = await deps.host.requestDecision({
      workspaceId: workspace.id, action: SEND_ACTION, operationId, bindingHash, ...decisionText(account, message),
      paths: message.attachments.map((file) => file.path),
      // A file that vanished or became unreadable while the dialog was open is a changed message, not an error.
      readCurrentBindingHash: () => prepareAttachments(workspace.path, matter.dir, body.prilohy).then((attachments) => sendBindingHash({ ...envelope, attachments }), () => "changed"),
    }, deps.signal);
  } catch (error) {
    if (error instanceof ApiError && error.code === "host_decision_stale") { advance(trail, "awaiting_host_decision", "stale"); return { trail, phase: "stale" }; }
    if (error instanceof ApiError && error.code === "host_decision_unavailable") { advance(trail, "awaiting_host_decision", "denied"); return { trail, phase: "denied", reason: "unavailable" }; }
    throw error;
  }
  const allowed = receipt.decision === "allow" && receipt.actorRef === "native-host"
    && await deps.host.validateReceipt(receipt, { workspaceId: workspace.id, operationId, action: SEND_ACTION, bindingHash })
    && (await deps.currentAccount()).allowSend;
  if (!allowed) { advance(trail, "awaiting_host_decision", "denied"); return { trail, phase: "denied", reason: "denied" }; }
  const currentMatter = await resolveWorkspaceFilePath(workspace.path, body.spis || ".", { allowRoot: true }).catch(() => null);
  const files = currentMatter === matter.dir ? await approvedFiles(matter.dir, message.attachments) : null;
  if (!files) { advance(trail, "awaiting_host_decision", "stale"); return { trail, phase: "stale" }; }

  if (deps.signal?.aborted) throw refused("host_decision_unavailable", "The send was cancelled before dispatch.", 409);
  advance(trail, "awaiting_host_decision", "sending");
  let id: MessageId;
  // A large message uploads its attachments first; until the creating request leaves, nothing can have been sent.
  let dispatched = false;
  const title = envelope.legalTitle;
  try {
    id = await client.createMessage({
      recipient: message.recipient, annotation: message.annotation,
      files,
      ...(envelope.references.senderRefNumber ? { senderRefNumber: envelope.references.senderRefNumber } : {}),
      ...(envelope.references.senderIdent ? { senderIdent: envelope.references.senderIdent } : {}),
      ...(envelope.references.recipientRefNumber ? { recipientRefNumber: envelope.references.recipientRefNumber } : {}),
      ...(envelope.references.recipientIdent ? { recipientIdent: envelope.references.recipientIdent } : {}),
      ...(envelope.references.toHands ? { toHands: envelope.references.toHands } : {}),
      personalDelivery: message.flags.personalDelivery,
      ...(title ? { legalTitle: { law: title.law, year: title.year, ...(title.sect ? { sect: title.sect } : {}), ...(title.par ? { par: title.par } : {}), ...(title.point ? { point: title.point } : {}) } } : {}),
      ...(envelope.messageType ? { messageType: envelope.messageType } : {}),
    }, { beforeCreate: () => { dispatched = true; deps.onDispatch?.(); } });
  } catch (error) {
    advance(trail, "sending", "failed");
    const failure = failureOf(error);
    return { trail, phase: "failed", ...failure, delivery: dispatched ? failure.delivery : "not_sent" };
  }
  advance(trail, "sending", "sent");
  const record = await recordSent({
    client, account, root: workspace.path, matter, message, id, now: (deps.now ?? (() => new Date()))(),
    wait: deps.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
  });
  return { trail, phase: "sent", messageId: id, record };
}

/** The HTTP answer of each terminal phase, in one place. */
export function sendResponse(outcome: SendOutcome): { state: "sent"; messageId: MessageId; record: SentRecord } {
  switch (outcome.phase) {
    case "sent": return { state: "sent", messageId: outcome.messageId, record: outcome.record };
    case "stale": throw new ApiError(409, "host_decision_stale", "An attachment or the message changed while it was awaiting approval. Nothing was sent; review the current version.");
    case "denied": throw outcome.reason === "denied"
      ? new ApiError(403, "data_box_send_denied", "The lawyer did not approve sending this message. Nothing was sent.")
      : new ApiError(409, "host_decision_unavailable", "The approval dialog of the desktop app was not answered. Nothing was sent.");
    case "failed": throw isdsApiError(outcome.error, { delivery: outcome.delivery, ...(outcome.delivery === "unknown"
      ? { note: "The data box service did not confirm the message. It may have been sent: check Sent messages in the data box before sending again." } : {}) });
  }
}
