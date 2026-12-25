import {
  MAX_BIG_MESSAGE_BYTES, MAX_BIG_MESSAGE_FILES, MAX_FILE_NAME_LENGTH, MAX_MESSAGE_BYTES, attachmentFormat, safeAttachmentName,
} from "./attachments.js";
import type { OperationName } from "./endpoints.js";
import { IsdsFailure, fail } from "./errors.js";
import { type DataBoxId, type MessageId, isDataBoxId, parseMessageId } from "./ids.js";
import { type MessageEnvelope, readEnvelope } from "./model.js";
import { element, nil } from "./soap.js";
import { hasUnsafeText } from "./text.js";
import { type XmlNode, childNode, childNodes, decodeXmlBase64, field, fieldFrom, xmlText } from "./xml.js";

/** A body part whose bytes the client streams as base64 between `before` and `after`, never as one string. */
export type StreamedBody = { before: string; base64Of: Uint8Array; after: string };
export type Call = (operation: OperationName, inner: string | StreamedBody) => Promise<XmlNode>;

export type Direction = "received" | "sent";

const invalid = (message: string): never => fail({ kind: "invalid_input", message });

const text = (name: string, value: string) => element(name, xmlText(value));
const textOrNil = (name: string, value: string | undefined) => (value === undefined || value === "" ? nil(name) : text(name, value));

function requireMessageId(id: MessageId): string {
  return parseMessageId(id) === null ? invalid("Invalid message id") : id;
}

function signedBytes(response: XmlNode): Uint8Array {
  return decodeXmlBase64(field(response, "dmSignature")) ??
    fail({ kind: "malformed_response", message: "Response has no valid dmSignature" });
}

export type OwnerInfo = { id: DataBoxId | null; name: string | null; type: string | null };

export async function ownerInfo(call: Call): Promise<OwnerInfo> {
  const result = await call("GetOwnerInfoFromLogin", element("dbDummy", ""));
  const owner = childNode(result, "dbOwnerInfo");
  return { id: readBox(owner).id, name: ownerName(owner), type: field(owner, "dbType") ?? null };
}

export type ListMessagesInput = {
  direction: Direction;
  from?: string;
  to?: string;
  offset?: number;
  limit?: number;
};

export type MessagePage = { messages: MessageEnvelope[]; nextOffset: number | null };

const ISO_DAY = /^(?!0000)\d{4}-\d{2}-\d{2}$/;
// XML Schema accepts midnight written as 24:00:00 and offsets through ±14:00.
const XSD_CLOCK = /^(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?|24:00:00(?:\.0+)?)(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/;

function dateTimeBound(value: string | undefined, name: string, endOfDay: boolean): string | undefined {
  if (value === undefined) return undefined;
  const day = value.slice(0, 10);
  // Only the UTC calendar check uses Date. The ISDS wire time stays in the caller's zone or Czech local time.
  if (!ISO_DAY.test(day) || new Date(day + "T00:00:00Z").getUTCDate() !== Number(day.slice(-2))) {
    return invalid(`${name} must contain a valid calendar date`);
  }
  if (value === day) return `${day}T${endOfDay ? "23:59:59.999" : "00:00:00"}`;
  if (value[10] !== "T" || !XSD_CLOCK.test(value.slice(11))) return invalid(`${name} must contain a valid time and offset`);
  return value;
}

export const DEFAULT_PAGE_SIZE = 100;
export const MAX_PAGE_SIZE = 1000;

export async function listMessages(call: Call, input: ListMessagesInput): Promise<MessagePage> {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(offset) || offset < 0) return invalid("offset must be a non-negative integer");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) return invalid(`limit must be 1..${MAX_PAGE_SIZE}`);

  const from = dateTimeBound(input.from, "from", false);
  const to = dateTimeBound(input.to, "to", true);
  // Every element of tListOfFReceivedInput / tListOfSentInput, in schema order. dmOffset is 1-based on the
  // wire; the public offset counts skipped records.
  const inner =
    textOrNil("dmFromTime", from) +
    textOrNil("dmToTime", to) +
    nil(input.direction === "received" ? "dmRecipientOrgUnitNum" : "dmSenderOrgUnitNum") +
    element("dmStatusFilter", "-1") +
    element("dmOffset", String(offset + 1)) +
    element("dmLimit", String(limit));
  const operation = input.direction === "received" ? "GetListOfReceivedMessages" : "GetListOfSentMessages";
  const result = await call(operation, inner);

  const messages = childNodes(childNode(result, "dmRecords"), "dmRecord").map((record) =>
    readEnvelope([record, childNode(record, "dmDm")]),
  );
  return { messages, nextOffset: messages.length >= limit ? offset + messages.length : null };
}

const WRONG_SERVICE = "1281";
const isWrongService = (error: unknown) => error instanceof IsdsFailure && error.detail.kind === "isds" && error.detail.code === WRONG_SERVICE;

/** A large-volume message answers the ordinary download with 1281; it then comes from the VoDZ service. */
export async function downloadSignedMessage(call: Call, id: MessageId, direction: Direction): Promise<Uint8Array> {
  const inner = element("dmID", requireMessageId(id));
  try {
    return signedBytes(await call(direction === "received" ? "SignedMessageDownload" : "SignedSentMessageDownload", inner));
  } catch (error) {
    if (!isWrongService(error)) throw error;
    return signedBytes(await call(direction === "received" ? "SignedBigMessageDownload" : "SignedSentBigMessageDownload", inner));
  }
}

export async function downloadSignedDeliveryInfo(call: Call, id: MessageId): Promise<Uint8Array> {
  const result = await call("GetSignedDeliveryInfo", element("dmID", requireMessageId(id)));
  return signedBytes(result);
}

export async function markDownloaded(call: Call, id: MessageId): Promise<void> {
  await call("MarkMessageAsDownloaded", element("dmID", requireMessageId(id)));
}

export const DATA_BOX_TYPES = [
  "FO", "PFO", "PFO_REQ", "PFO_ADVOK", "PFO_DANPOR", "PFO_INSSPR", "PFO_AUDITOR",
  "PFO_ZNALEC", "PFO_TLUMOCNIK", "PFO_ARCH", "PFO_AIAT", "PFO_AZI",
  "PO", "PO_ZAK", "PO_REQ", "OVM", "OVM_NOTAR", "OVM_EXEKUT", "OVM_REQ", "OVM_FO", "OVM_PFO", "OVM_PO",
] as const;

export type DataBoxType = (typeof DATA_BOX_TYPES)[number];

export type FindDataBoxInput = { dbId?: DataBoxId; ic?: string; name?: string; type?: DataBoxType };

export type DataBoxInfo = {
  id: DataBoxId | null;
  name: string | null;
  ic: string | null;
  type: string | null;
  state: string | null;
  effectiveOvm: boolean | null;
  address: string | null;
};

function ownerName(owner: XmlNode | undefined): string | null {
  const firm = field(owner, "firmName");
  const first = field(owner, "pnFirstName");
  const last = field(owner, "pnLastName");
  const person = [first, last].filter((part) => part !== undefined && part !== "").join(" ");
  return firm !== undefined && firm !== "" ? firm : person === "" ? null : person;
}

function readBox(owner: XmlNode | undefined): DataBoxInfo {
  const get = (name: string) => fieldFrom([owner], name) ?? null;
  const rawId = get("dbID");
  const rawEffective = get("dbEffectiveOVM");
  let effectiveOvm: boolean | null = null;
  if (rawEffective === "true" || rawEffective === "1") effectiveOvm = true;
  if (rawEffective === "false" || rawEffective === "0") effectiveOvm = false;
  const street = [get("adStreet"), get("adNumberInStreet")].filter((part) => part !== null).join(" ");
  const address = [street, get("adCity"), get("adZipCode")].filter((part) => part !== "" && part !== null).join(", ");
  return {
    id: rawId !== null && isDataBoxId(rawId) ? rawId : null,
    name: ownerName(owner),
    ic: get("ic"),
    type: get("dbType"),
    state: get("dbState"),
    effectiveOvm,
    address: address === "" ? null : address,
  };
}

/** Every child of tDbOwnerInfo in schema order; FindDataBox sends all of them, nil when not searched for. */
const OWNER_INFO_FIELDS = [
  "dbID", "dbType", "ic", "pnFirstName", "pnMiddleName", "pnLastName", "pnLastNameAtBirth", "firmName", "biDate", "biCity", "biCounty",
  "biState", "adCity", "adStreet", "adNumberInStreet", "adNumberInMunicipality", "adZipCode", "adState", "nationality", "email",
  "telNumber", "identifier", "registryCode", "dbState", "dbEffectiveOVM", "dbOpenAddressing",
] as const;

export async function findDataBox(call: Call, input: FindDataBoxInput): Promise<DataBoxInfo[]> {
  if (input.dbId === undefined && input.ic === undefined && input.name === undefined) {
    return invalid("findDataBox needs at least one of dbId, ic or name");
  }
  if (input.type !== undefined && !DATA_BOX_TYPES.includes(input.type)) return invalid("Unknown data box type");
  const given: Partial<Record<(typeof OWNER_INFO_FIELDS)[number], string>> = { dbID: input.dbId, dbType: input.type, ic: input.ic, firmName: input.name };
  const inner = element("dbOwnerInfo", OWNER_INFO_FIELDS.map((name) => textOrNil(name, given[name])).join(""));
  const result = await call("FindDataBox", inner);
  return childNodes(childNode(result, "dbResults"), "dbOwnerInfo").map(readBox);
}

export type SearchDataBoxType = "GENERAL" | "ADDRESS" | "ICO" | "IDOVM" | "DBID";
export type SearchDataBoxScope = "ALL" | "OVM" | "PO" | "PFO" | "FO";
export type SearchDataBoxInput = {
  text: string;
  type?: SearchDataBoxType;
  scope?: SearchDataBoxScope;
  page?: number;
  pageSize?: number;
};
export type SearchDataBoxResult = {
  boxes: DataBoxInfo[];
  totalCount: number;
  lastPage: boolean;
};

const SEARCH_TYPES: readonly SearchDataBoxType[] = ["GENERAL", "ADDRESS", "ICO", "IDOVM", "DBID"];
const SEARCH_SCOPES: readonly SearchDataBoxScope[] = ["ALL", "OVM", "PO", "PFO", "FO"];

function readSearchResult(item: XmlNode): DataBoxInfo {
  const rawId = field(item, "dbID");
  const type = field(item, "dbType") ?? null;
  const idOvm = field(item, "dbIdOVM") ?? null;
  return {
    id: rawId !== undefined && isDataBoxId(rawId) ? rawId : null,
    name: field(item, "dbName") ?? null,
    ic: field(item, "dbICO") ?? null,
    type,
    state: field(item, "dbSendOptions") ?? null,
    effectiveOvm: Boolean(idOvm) || Boolean(type?.startsWith("OVM")),
    address: field(item, "dbAddress") ?? null,
  };
}

/** Full-text and typed search across all data box types via ISDSSearch3 (`db_search.wsdl`). */
export async function searchDataBoxes(call: Call, input: SearchDataBoxInput): Promise<SearchDataBoxResult> {
  const searchText = input.text.trim();
  if (searchText.length < 2 || searchText.length > 200) {
    return invalid("searchText must be between 2 and 200 characters");
  }
  const searchType = input.type ?? "GENERAL";
  if (!SEARCH_TYPES.includes(searchType)) return invalid("Unknown searchType");
  const searchScope = input.scope ?? "ALL";
  if (!SEARCH_SCOPES.includes(searchScope)) return invalid("Unknown searchScope");
  const page = input.page ?? 0;
  if (!Number.isInteger(page) || page < 0) return invalid("Invalid page");
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25));

  const inner =
    text("searchText", searchText) +
    text("searchType", searchType) +
    text("searchScope", searchScope) +
    text("page", String(page)) +
    text("pageSize", String(pageSize)) +
    text("highlighting", "false");

  let result: XmlNode;
  try {
    result = await call("ISDSSearch3", inner);
  } catch (error) {
    if (error instanceof IsdsFailure && (error.detail.kind === "not_found" || (error.detail.kind === "isds" && error.detail.code === "0003"))) {
      return { boxes: [], totalCount: 0, lastPage: true };
    }
    throw error;
  }
  const boxes = childNodes(childNode(result, "dbResults"), "dbResult").map(readSearchResult);
  const rawTotal = field(result, "totalCount");
  const parsedTotal = rawTotal ? Number(rawTotal) : Number.NaN;
  const totalCount = Number.isFinite(parsedTotal) && parsedTotal >= 0 ? parsedTotal : boxes.length;
  const lastPage = field(result, "lastPage") !== "false";
  return { boxes, totalCount, lastPage };
}

export type LegalTitle = { law?: string; year?: string; sect?: string; par?: string; point?: string };

export type OutgoingFile = { name: string; mimeType: string; bytes: Uint8Array };

export type CreateMessageInput = {
  recipient: DataBoxId;
  annotation: string;
  files: readonly OutgoingFile[];
  senderRefNumber?: string;
  senderIdent?: string;
  recipientRefNumber?: string;
  recipientIdent?: string;
  toHands?: string;
  personalDelivery?: boolean;
  allowSubstDelivery?: boolean;
  legalTitle?: LegalTitle;
  /**
   * Postal data message subtype (dmType): I = initiating message whose reply the sender pays (needs senderRefNumber and a
   * contract with Česká pošta), O = that reply (recipientRefNumber copies the initiator's senderRefNumber), E = pay from
   * credit instead of the contract. Omitted for a public message or an ordinary postal one.
   */
  messageType?: MessageType;
};

export const MESSAGE_TYPES = ["I", "O", "E"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/** `beforeCreate` runs right before the request that creates the message; uploads of a large message come earlier. */
export type CreateMessageHooks = { beforeCreate?: () => void };

const MIME_TOKEN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

function referenceOrNil(name: string, value: string | undefined): string {
  // XSD counts Unicode characters, including a supplementary character as one.
  if (value !== undefined && !/^.{0,50}$/su.test(value)) return invalid(`${name} exceeds 50 characters`);
  return textOrNil(name, value);
}

function integerOrNil(name: string, value: string | undefined): string {
  if (value && !/^[ \t\r\n]*[+-]?[0-9]+[ \t\r\n]*$/.test(value)) return invalid(`${name} must be an integer`);
  return textOrNil(name, value);
}

type CheckedFile = { name: string; metaType: "main" | "enclosure"; file: OutgoingFile };

function checkedFile(file: OutgoingFile, index: number): CheckedFile {
  const name = safeAttachmentName(file.name, index);
  if (name.length > MAX_FILE_NAME_LENGTH) return invalid("File name is too long");
  if (attachmentFormat(name) === null) return invalid(`File type of "${name}" is not allowed in a data message`);
  if (!MIME_TOKEN.test(file.mimeType)) return invalid(`Invalid MIME type for "${name}"`);
  if (file.bytes.byteLength === 0) return invalid(`File "${name}" is empty`);
  return { name, metaType: index === 0 ? "main" : "enclosure", file };
}

const base64View = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");

function inlineFile({ name, metaType, file }: CheckedFile): string {
  // A view over the caller's bytes; Buffer.from(Uint8Array) would copy the whole attachment first.
  return (
    `<v20:dmFile dmMimeType="${xmlText(file.mimeType)}" dmFileMetaType="${metaType}" dmFileDescr="${xmlText(name)}">` +
    `<v20:dmEncodedContent>${base64View(file.bytes)}</v20:dmEncodedContent></v20:dmFile>`
  );
}

export type UploadedAttachment = { id: string; hash1: { value: string; alg: string }; hash2: { value: string; alg: string } };

function uploadedHash(result: XmlNode, name: string): { value: string; alg: string } {
  const value = field(result, name), alg = field(childNode(result, name), "AttHashAlg");
  return value && alg ? { value, alg } : fail({ kind: "malformed_response", message: `UploadAttachment returned no ${name}` });
}

/** One attachment of a large-volume message, streamed as base64; ISDS keeps it for two hours until CreateBigMessage. */
async function uploadAttachment(call: Call, { name, file }: CheckedFile): Promise<UploadedAttachment> {
  const result = await call("UploadAttachment", {
    before: `<v20:dmFile dmMimeType="${xmlText(file.mimeType)}" dmFileDescr="${xmlText(name)}"><v20:dmEncodedContent>`,
    base64Of: file.bytes,
    after: `</v20:dmEncodedContent></v20:dmFile>`,
  });
  const id = field(result, "dmAttID");
  if (!id) return fail({ kind: "malformed_response", message: "UploadAttachment returned no dmAttID" });
  return { id, hash1: uploadedHash(result, "dmAttHash1"), hash2: uploadedHash(result, "dmAttHash2") };
}

function externalFile(metaType: CheckedFile["metaType"], uploaded: UploadedAttachment): string {
  return `<v20:dmExtFile dmFileMetaType="${metaType}" dmAttID="${xmlText(uploaded.id)}"` +
    ` dmAttHash1="${xmlText(uploaded.hash1.value)}" dmAttHash1Alg="${xmlText(uploaded.hash1.alg)}"` +
    ` dmAttHash2="${xmlText(uploaded.hash2.value)}" dmAttHash2Alg="${xmlText(uploaded.hash2.alg)}"/>`;
}

export async function createMessage(call: Call, input: CreateMessageInput, hooks: CreateMessageHooks = {}): Promise<MessageId> {
  if (!isDataBoxId(input.recipient)) return invalid("Invalid recipient data box id");
  const annotation = input.annotation.trim();
  if (annotation === "" || annotation.length > 255) return invalid("dmAnnotation must be 1..255 characters");
  // The lawyer approved this exact text, so it is refused rather than silently altered.
  const single = { dmAnnotation: annotation, dmSenderRefNumber: input.senderRefNumber, dmSenderIdent: input.senderIdent,
    dmRecipientRefNumber: input.recipientRefNumber, dmRecipientIdent: input.recipientIdent, dmToHands: input.toHands };
  for (const [name, value] of Object.entries(single)) {
    if (value !== undefined && hasUnsafeText(value)) return invalid(`${name} contains control or bidi characters`);
  }
  if (input.files.length === 0) return invalid("A message needs at least one file");
  const total = input.files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  if (total > MAX_BIG_MESSAGE_BYTES) return invalid("Message exceeds the 100 MB limit of a large-volume data message");
  const large = total > MAX_MESSAGE_BYTES;
  if (large && input.files.length > MAX_BIG_MESSAGE_FILES) return invalid(`A large-volume data message has at most ${MAX_BIG_MESSAGE_FILES} files`);
  if (input.messageType !== undefined && !MESSAGE_TYPES.includes(input.messageType)) return invalid("Unknown message type");
  if (input.messageType === "I" && !input.senderRefNumber) return invalid("An initiating postal message needs the sender's reference number");
  if (input.messageType === "O" && !input.recipientRefNumber) return invalid("A reply postal message needs the initiating message's reference number");

  const title = input.legalTitle ?? {};
  // All 18 children of gMessageEnvelopeSub are required, including its nillable fields.
  const envelope =
    nil("dmSenderOrgUnit") +
    nil("dmSenderOrgUnitNum") +
    text("dbIDRecipient", input.recipient) +
    nil("dmRecipientOrgUnit") +
    nil("dmRecipientOrgUnitNum") +
    textOrNil("dmToHands", input.toHands) +
    text("dmAnnotation", annotation) +
    referenceOrNil("dmRecipientRefNumber", input.recipientRefNumber) +
    referenceOrNil("dmSenderRefNumber", input.senderRefNumber) +
    referenceOrNil("dmRecipientIdent", input.recipientIdent) +
    referenceOrNil("dmSenderIdent", input.senderIdent) +
    integerOrNil("dmLegalTitleLaw", title.law) +
    integerOrNil("dmLegalTitleYear", title.year) +
    textOrNil("dmLegalTitleSect", title.sect) +
    textOrNil("dmLegalTitlePar", title.par) +
    textOrNil("dmLegalTitlePoint", title.point) +
    textOrNil("dmPersonalDelivery", input.personalDelivery?.toString()) +
    textOrNil("dmAllowSubstDelivery", input.allowSubstDelivery?.toString());
  const checked = input.files.map(checkedFile);
  const dmEnvelope = `<v20:dmEnvelope${input.messageType ? ` dmType="${input.messageType}"` : ""}>${envelope}</v20:dmEnvelope>`;

  let result: XmlNode;
  if (!large) {
    const files = checked.map(inlineFile).join("");
    hooks.beforeCreate?.();
    result = await call("CreateMessage", dmEnvelope + element("dmFiles", files));
  } else {
    // One upload at a time keeps one attachment in flight (RAM budget); the main document stays first.
    const uploaded: string[] = [];
    for (const file of checked) uploaded.push(externalFile(file.metaType, await uploadAttachment(call, file)));
    hooks.beforeCreate?.();
    result = await call("CreateBigMessage", dmEnvelope + element("dmFiles", uploaded.join("")));
  }
  const id = parseMessageId(field(result, "dmID") ?? "");
  return id ?? fail({ kind: "malformed_response", message: "CreateMessage returned no dmID" });
}
