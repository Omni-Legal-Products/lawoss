import { randomUUID } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { fail } from "./errors.js";

export type XmlNode = { readonly [key: string]: unknown };

const ALWAYS_LIST = new Set(["dmRecord", "dmFile", "dbOwnerInfo", "dmEvent"]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ALWAYS_LIST.has(name),
});

export function isNode(value: unknown): value is XmlNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// fast-xml-parser needs tens of bytes per character of a long text node (over 1 GB for one 20 MB message),
// so long base64 runs (dmSignature, dmEncodedContent) are cut out before parsing and put back afterwards.
// The length threshold lives in the replacer: a counted quantifier such as {65536,} overflows V8's regexp stack
// on runs over about 5 MB (Node and Electron), while Bun accepts it.
const BASE64_TEXT = /(?<=>)[A-Za-z0-9+/=\s]+(?=<)/g;
const LONG_TEXT_CHARS = 65536;

function restoreLongText(value: unknown, blobs: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return blobs.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => restoreLongText(item, blobs));
  if (!isNode(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreLongText(item, blobs)]));
}

export function parseXml(text: string): XmlNode {
  const nonce = randomUUID();
  const blobs = new Map<string, string>();
  const small = text.replace(BASE64_TEXT, (run) => {
    if (run.length < LONG_TEXT_CHARS) return run;
    const placeholder = `isds-blob-${nonce}-${blobs.size}`;
    blobs.set(placeholder, run.trim());
    return placeholder;
  });
  try {
    const parsed: unknown = parser.parse(small);
    const restored = blobs.size === 0 ? parsed : restoreLongText(parsed, blobs);
    if (isNode(restored)) return restored;
  } catch {
    // reported below with a uniform message
  }
  return fail({ kind: "malformed_response", message: "Response is not valid XML" });
}

/** xsd:base64Binary allows XML whitespace. Node's decoder alone silently discards damaged input. */
export function decodeXmlBase64(value: string | undefined): Uint8Array | null {
  if (!value) return null;
  const encoded = value.replace(/[ \t\n\r]+/g, "");
  if (!encoded.length || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;

  // In the final quartet any bits beyond the last complete byte must be zero.
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  if (padding) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const lastDigit = alphabet.indexOf(encoded.charAt(encoded.length - padding - 1));
    const unusedBits = padding === 2 ? 0b1111 : 0b11;
    if ((lastDigit & unusedBits) !== 0) return null;
  }
  return Buffer.from(encoded, "base64");
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// XML 1.0 forbids most control characters even when escaped, so they cannot be sent at all.
export function stripInvalidXmlChars(value: string): string {
  return value.replace(/[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu, "");
}

export function xmlText(value: string): string {
  return escapeXml(stripInvalidXmlChars(value));
}

export function childNode(node: XmlNode | undefined, name: string): XmlNode | undefined {
  const value = node === undefined ? undefined : node[name];
  const first = Array.isArray(value) ? value[0] : value;
  return isNode(first) ? first : undefined;
}

export function childNodes(node: XmlNode | undefined, name: string): XmlNode[] {
  const value = node === undefined ? undefined : node[name];
  const items = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return items.filter(isNode);
}

function scalar(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (isNode(value)) {
    const text = value["#text"];
    return typeof text === "string" ? text : undefined;
  }
  return undefined;
}

// ISDS puts the same field on an element as an attribute or as a child depending on the service.
export function field(node: XmlNode | undefined, name: string): string | undefined {
  if (node === undefined) return undefined;
  const fromAttribute = scalar(node[`@_${name}`]);
  if (fromAttribute !== undefined) return fromAttribute;
  const value = node[name];
  return scalar(Array.isArray(value) ? value[0] : value);
}

export function fieldFrom(nodes: readonly (XmlNode | undefined)[], name: string): string | undefined {
  for (const node of nodes) {
    const value = field(node, name);
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}
