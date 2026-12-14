import { type DataBoxId, type MessageId, parseDataBoxId, parseMessageId } from "./ids.js";
import { type XmlNode, childNode, childNodes, fieldFrom } from "./xml.js";

export const MESSAGE_STATUS_TEXT = {
  1: "Podána",
  2: "Označena časovým razítkem",
  3: "Neprošla AV kontrolou",
  4: "Dodána do schránky adresáta",
  5: "Uplynulo 10 dní bez doručení přihlášením",
  6: "Doručena přihlášením",
  7: "Přečtena",
  8: "Nedoručitelná",
  9: "Obsah smazán",
  10: "V datovém trezoru",
} as const;

export type MessageStatus = keyof typeof MESSAGE_STATUS_TEXT;

export function isMessageStatus(value: number): value is MessageStatus {
  return Number.isInteger(value) && value >= 1 && value <= 10;
}

export type MessageEnvelope = {
  id: MessageId | null;
  senderName: string | null;
  senderBoxId: DataBoxId | null;
  recipientName: string | null;
  recipientBoxId: DataBoxId | null;
  annotation: string | null;
  senderRefNumber: string | null;
  recipientRefNumber: string | null;
  senderIdent: string | null;
  recipientIdent: string | null;
  deliveryTime: string | null;
  acceptanceTime: string | null;
  status: MessageStatus | null;
  statusText: string | null;
  /** A large-volume message (VoDZ), downloaded through the VoDZ service. */
  largeVolume: boolean;
  senderAddress: string | null;
  /** dmSenderType: 10 = public authority (OVM), 20 = legal person, 30 = self-employed person, 40 = natural person. */
  senderType: number | null;
  recipientAddress: string | null;
  ambiguousRecipient: boolean | null;
  senderOrgUnit: string | null;
  recipientOrgUnit: string | null;
  toHands: string | null;
  personalDelivery: boolean | null;
  allowSubstDelivery: boolean | null;
  legalTitle: { law: string | null; year: string | null; sect: string | null; par: string | null; point: string | null } | null;
  /** dmAttachmentSize: the attachments' size in kB as ISDS states it. */
  attachmentSizeKb: number | null;
  /** ISDS message subtype (dmType): I = initiating postal message whose reply the sender pays, O = such a reply, K = commercial; null = public. */
  messageType: string | null;
};

export type DeliveryEvent = { time: string | null; description: string | null };

export function parseStatus(raw: string | undefined): MessageStatus | null {
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return null;
  const value = Number(raw);
  return isMessageStatus(value) ? value : null;
}

// `scopes` lists the nodes to search in priority order: dmMessageStatus lives on dmRecord while
// the rest of the envelope sits in dmDm, and downloads put the delivery times on the outer element.
const flag = (raw: string | null): boolean | null => raw === "true" || raw === "1" ? true : raw === "false" || raw === "0" ? false : null;
const integer = (raw: string | null): number | null => raw !== null && /^\d{1,9}$/.test(raw) ? Number(raw) : null;

function legalTitle(get: (name: string) => string | null): MessageEnvelope["legalTitle"] {
  const title = { law: get("dmLegalTitleLaw"), year: get("dmLegalTitleYear"), sect: get("dmLegalTitleSect"), par: get("dmLegalTitlePar"), point: get("dmLegalTitlePoint") };
  return Object.values(title).some((part) => part !== null) ? title : null;
}

export function readEnvelope(scopes: readonly (XmlNode | undefined)[]): MessageEnvelope {
  const get = (name: string): string | null => fieldFrom(scopes, name) ?? null;
  const senderBox = get("dbIDSender");
  const recipientBox = get("dbIDRecipient");
  const rawId = get("dmID");
  const status = parseStatus(fieldFrom(scopes, "dmMessageStatus"));
  return {
    id: rawId === null ? null : parseMessageId(rawId),
    senderName: get("dmSender"),
    senderBoxId: senderBox === null ? null : parseDataBoxId(senderBox),
    recipientName: get("dmRecipient"),
    recipientBoxId: recipientBox === null ? null : parseDataBoxId(recipientBox),
    annotation: get("dmAnnotation"),
    senderRefNumber: get("dmSenderRefNumber"),
    recipientRefNumber: get("dmRecipientRefNumber"),
    senderIdent: get("dmSenderIdent"),
    recipientIdent: get("dmRecipientIdent"),
    deliveryTime: get("dmDeliveryTime"),
    acceptanceTime: get("dmAcceptanceTime"),
    status,
    statusText: status === null ? null : MESSAGE_STATUS_TEXT[status],
    largeVolume: flag(get("dmVODZ")) === true,
    messageType: get("dmType"),
    senderAddress: get("dmSenderAddress"),
    senderType: integer(get("dmSenderType")),
    recipientAddress: get("dmRecipientAddress"),
    ambiguousRecipient: flag(get("dmAmbiguousRecipient")),
    senderOrgUnit: get("dmSenderOrgUnit"),
    recipientOrgUnit: get("dmRecipientOrgUnit"),
    toHands: get("dmToHands"),
    personalDelivery: flag(get("dmPersonalDelivery")),
    allowSubstDelivery: flag(get("dmAllowSubstDelivery")),
    legalTitle: legalTitle(get),
    attachmentSizeKb: integer(get("dmAttachmentSize")),
  };
}

export function readEvents(container: XmlNode | undefined): DeliveryEvent[] {
  return childNodes(childNode(container, "dmEvents"), "dmEvent").map((event) => ({
    time: fieldFrom([event], "dmEventTime") ?? null,
    description: fieldFrom([event], "dmEventDescr") ?? null,
  }));
}
