import { dedupeNames, safeAttachmentName } from "./attachments.js";
import { fail } from "./errors.js";
import { type DeliveryEvent, type MessageEnvelope, readEnvelope, readEvents } from "./model.js";
import { type XmlNode, childNode, childNodes, decodeXmlBase64, field, isNode, parseXml } from "./xml.js";

export type ZfoFile = {
  name: string;
  originalName: string | null;
  mimeType: string | null;
  /** dmFileMetaType: main (the filing itself), enclosure, signature or meta. */
  metaType: string | null;
  bytes: Uint8Array;
};

export type MessageHash = { algorithm: string | null; value: string };

export type ParsedZfo = {
  kind: "message" | "delivery_info";
  signatureVerified: false;
  envelope: MessageEnvelope;
  events: DeliveryEvent[];
  hash: MessageHash | null;
  hasTimestamp: boolean;
  files: ZfoFile[];
  unreadableFiles: string[];
};

// ContentInfo → SignedData → encapContentInfo → eContent, read with a minimal BER walker. A general ASN.1
// parser (asn1js) speculatively decodes OCTET STRING contents as nested ASN.1, so its node count depends on
// the sender's payload and a 20 MB attachment can exceed any fixed node cap. The signature is not verified,
// so nothing else in the CMS structure is needed.
const SIGNED_DATA_OID = Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02);
const MAX_DEPTH = 32;

type Tlv = { tag: number; constructed: boolean; start: number; end: number | null };

function notCms(): never {
  return fail({ kind: "not_cms" });
}

function readTlv(bytes: Uint8Array, pos: number, limit: number): Tlv {
  if (pos + 2 > limit) notCms();
  const tag = bytes[pos] ?? notCms();
  if ((tag & 0x1f) === 0x1f) notCms();
  const constructed = (tag & 0x20) !== 0;
  const first = bytes[pos + 1] ?? notCms();
  if (first === 0x80) {
    if (!constructed) notCms();
    return { tag, constructed, start: pos + 2, end: null };
  }
  if (first < 0x80) {
    const end = pos + 2 + first;
    return end > limit ? notCms() : { tag, constructed, start: pos + 2, end };
  }
  const count = first & 0x7f;
  if (count > 4 || pos + 2 + count > limit) notCms();
  let length = 0;
  for (let i = 0; i < count; i += 1) length = length * 256 + (bytes[pos + 2 + i] ?? notCms());
  const end = pos + 2 + count + length;
  return end > limit ? notCms() : { tag, constructed, start: pos + 2 + count, end };
}

/** Walks the children of a constructed TLV; returns the position right after it (after the end-of-contents octets if indefinite). */
function walk(bytes: Uint8Array, parent: Tlv, limit: number, depth: number, visit?: (child: Tlv) => void): number {
  if (depth > MAX_DEPTH || !parent.constructed) notCms();
  const stop = parent.end ?? limit;
  let pos = parent.start;
  for (;;) {
    if (parent.end === null && bytes[pos] === 0 && bytes[pos + 1] === 0) return pos + 2;
    if (pos === parent.end) return pos;
    const child = readTlv(bytes, pos, stop);
    visit?.(child);
    pos = child.end ?? walk(bytes, child, stop, depth + 1);
  }
}

/** The first `count` children of a constructed TLV, without collecting the rest. */
function firstChildren(bytes: Uint8Array, parent: Tlv, limit: number, depth: number, count: number): (Tlv | undefined)[] {
  const items: Tlv[] = [];
  walk(bytes, parent, limit, depth, (child) => { if (items.length < count) items.push(child); });
  return Array.from({ length: count }, (_, i) => items[i]);
}

function sameBytes(bytes: Uint8Array, tlv: Tlv, expected: Uint8Array): boolean {
  return tlv.end !== null && tlv.end - tlv.start === expected.length && expected.every((byte, i) => bytes[tlv.start + i] === byte);
}

// Real ZFOs use 1000-byte parts; a payload of tiny or empty parts only inflates memory (one object per part).
const MIN_AVERAGE_PART_BYTES = 64;

function octets(bytes: Uint8Array, tlv: Tlv, limit: number, depth: number, out: Uint8Array[]): void {
  if ((tlv.tag & 0xdf) !== 0x04) notCms();
  if (!tlv.constructed) {
    const end = tlv.end ?? notCms();
    if (end === tlv.start) return;
    if (out.length > bytes.byteLength / MIN_AVERAGE_PART_BYTES + 16) notCms();
    out.push(bytes.subarray(tlv.start, end));
    return;
  }
  walk(bytes, tlv, limit, depth, (part) => octets(bytes, part, tlv.end ?? limit, depth + 1, out));
}

function unwrapCms(bytes: Uint8Array): Uint8Array {
  const limit = bytes.byteLength;
  const contentInfo = readTlv(bytes, 0, limit);
  if (contentInfo.tag !== 0x30) notCms();
  const [type, wrapped] = firstChildren(bytes, contentInfo, limit, 0, 2);
  if (!type || type.tag !== 0x06 || !sameBytes(bytes, type, SIGNED_DATA_OID) || !wrapped || wrapped.tag !== 0xa0) notCms();
  const [signedData] = firstChildren(bytes, wrapped, limit, 1, 1);
  if (!signedData || signedData.tag !== 0x30) notCms();
  const [, , encap] = firstChildren(bytes, signedData, limit, 2, 3);
  if (!encap || encap.tag !== 0x30) notCms();
  const [, explicit] = firstChildren(bytes, encap, limit, 3, 2);
  if (!explicit) return fail({ kind: "invalid_zfo", message: "SignedData has no encapsulated content" });
  if (explicit.tag !== 0xa0) notCms();
  const [content] = firstChildren(bytes, explicit, limit, 4, 1);
  if (!content) return fail({ kind: "invalid_zfo", message: "SignedData has no encapsulated content" });
  const parts: Uint8Array[] = [];
  octets(bytes, content, limit, 5, parts);
  return parts.length === 1 ? (parts[0] ?? notCms()) : Buffer.concat(parts);
}

function readFiles(containers: readonly (XmlNode | undefined)[]): Pick<ParsedZfo, "files" | "unreadableFiles"> {
  const nodes = containers.flatMap((container) => childNodes(childNode(container, "dmFiles"), "dmFile"));
  const decoded: { original: string | null; mimeType: string | null; metaType: string | null; bytes: Uint8Array }[] = [];
  const unreadableFiles: string[] = [];
  nodes.forEach((node, index) => {
    const original = field(node, "dmFileDescr") ?? null;
    const bytes = decodeXmlBase64(field(node, "dmEncodedContent"));
    if (bytes === null) {
      unreadableFiles.push(safeAttachmentName(original, index));
      return;
    }
    decoded.push({ original, mimeType: field(node, "dmMimeType") ?? null, metaType: field(node, "dmFileMetaType") ?? null, bytes });
  });
  const names = dedupeNames(decoded.map((file, index) => safeAttachmentName(file.original, index)));
  const files = decoded.map((file, index) => ({
    name: names[index] ?? `attachment_${index}`,
    originalName: file.original,
    mimeType: file.mimeType,
    metaType: file.metaType,
    bytes: file.bytes,
  }));
  return { files, unreadableFiles };
}

export function parseZfo(bytes: Uint8Array): ParsedZfo {
  const xml = new TextDecoder("utf-8").decode(unwrapCms(bytes));
  const root = parseXml(xml);
  const response = Object.entries(root).find(([key, value]) => !key.startsWith("?") && isNode(value))?.[1];
  const responseNode = isNode(response) ? response : undefined;
  const returned = childNode(responseNode, "dmReturnedMessage");
  const delivery = childNode(responseNode, "dmDelivery");
  const holder = returned ?? delivery;
  const dm = childNode(holder, "dmDm");
  if (holder === undefined || dm === undefined) {
    return fail({ kind: "invalid_zfo", message: "Payload contains no dmDm" });
  }
  const rawHash = field(holder, "dmHash")?.trim() ?? "";
  const hash: MessageHash | null = rawHash
    ? { algorithm: field(childNode(holder, "dmHash"), "algorithm") ?? null, value: rawHash }
    : null;
  return {
    kind: returned === undefined ? "delivery_info" : "message",
    signatureVerified: false,
    envelope: readEnvelope([dm, holder]),
    events: readEvents(holder),
    hash,
    hasTimestamp: Boolean(field(holder, "dmQTimestamp")),
    ...readFiles([dm, holder]),
  };
}
