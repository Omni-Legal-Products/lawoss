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
// A linear indexOf scan avoids full-string lookbehind regexes over 30 MB payloads and skips short nodes in O(1).
const LONG_TEXT_CHARS = 65536;

function isBase64OrXmlSpace(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 47 ||
    code === 61 ||
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13
  );
}

function isPureBase64Span(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (!isBase64OrXmlSpace(text.charCodeAt(i))) return false;
  }
  return true;
}

function extractLargeBase64Tags(text: string, nonce: string): { small: string; blobs: Map<string, string> } | null {
  let pos = 0;
  let cursor = 0;
  let chunks: string[] | null = null;
  let blobs: Map<string, string> | null = null;

  for (;;) {
    const gt = text.indexOf(">", pos);
    if (gt === -1) break;
    const lt = text.indexOf("<", gt + 1);
    if (lt === -1) break;
    const contentStart = gt + 1;
    if (lt - contentStart >= LONG_TEXT_CHARS && isPureBase64Span(text, contentStart, lt)) {
      blobs ??= new Map();
      chunks ??= [];
      const placeholder = `isds-blob-${nonce}-${blobs.size}`;
      blobs.set(placeholder, text.slice(contentStart, lt).trim());
      chunks.push(text.slice(cursor, contentStart), placeholder);
      cursor = lt;
    }
    pos = lt;
  }

  if (!blobs || !chunks) return null;
  chunks.push(text.slice(cursor));
  return { small: chunks.join(""), blobs };
}

function restoreLongText(value: unknown, blobs: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return blobs.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => restoreLongText(item, blobs));
  if (!isNode(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreLongText(item, blobs)]));
}

export function parseXml(text: string): XmlNode {
  const nonce = randomUUID();
  const extracted = extractLargeBase64Tags(text, nonce);
  try {
    const parsed: unknown = parser.parse(extracted ? extracted.small : text);
    const restored = extracted ? restoreLongText(parsed, extracted.blobs) : parsed;
    if (isNode(restored)) return restored;
  } catch {
    // reported below with a uniform message
  }
  return fail({ kind: "malformed_response", message: "Response is not valid XML" });
}

function base64DigitValue(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}

/** xsd:base64Binary allows XML whitespace. Node's decoder alone silently discards damaged input. */
export function decodeXmlBase64(value: string | undefined): Uint8Array | null {
  if (!value) return null;
  let count = 0;
  let padding = 0;
  let lastDigitCode = -1;

  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    if (code === 61) {
      padding += 1;
      if (padding > 2) return null;
      count += 1;
      continue;
    }
    if (padding > 0 || base64DigitValue(code) < 0) return null;
    lastDigitCode = code;
    count += 1;
  }

  if (count === 0 || count % 4 !== 0 || lastDigitCode < 0) return null;
  if (padding > 0) {
    const lastDigit = base64DigitValue(lastDigitCode);
    const unusedBits = padding === 2 ? 0b1111 : 0b11;
    if ((lastDigit & unusedBits) !== 0) return null;
  }
  return Buffer.from(value, "base64");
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
