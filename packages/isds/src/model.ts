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
    largeVolume: get("dmVODZ") === "true" || get("dmVODZ") === "1",
    messageType: get("dmType"),
  };
}

export function readEvents(container: XmlNode | undefined): DeliveryEvent[] {
  return childNodes(childNode(container, "dmEvents"), "dmEvent").map((event) => ({
    time: fieldFrom([event], "dmEventTime") ?? null,
    description: fieldFrom([event], "dmEventDescr") ?? null,
  }));
}
