import { expect, test } from "bun:test";
import { childNode, decodeXmlBase64, field, parseXml } from "../src/xml";

test("decodeXmlBase64 accepts valid XML whitespace and strict padding", () => {
  expect(Buffer.from(decodeXmlBase64("QU JD\r\n\t")!).toString("utf8")).toBe("ABC");
  expect(Buffer.from(decodeXmlBase64("QUI\n=")!).toString("utf8")).toBe("AB");
  expect(Buffer.from(decodeXmlBase64("QQ==")!.subarray(0)).toString("utf8")).toBe("A");
});

test("decodeXmlBase64 rejects malformed characters, non-XML whitespace, bad lengths, and non-zero unused bits", () => {
  expect(decodeXmlBase64(undefined)).toBeNull();
  expect(decodeXmlBase64("")).toBeNull();
  expect(decodeXmlBase64("   \r\n  ")).toBeNull();
  expect(decodeXmlBase64("====")).toBeNull();
  expect(decodeXmlBase64("QUJ")).toBeNull();
  expect(decodeXmlBase64("QUJD\v")).toBeNull();
  expect(decodeXmlBase64("QU=D")).toBeNull();
  expect(decodeXmlBase64("QUJ===")).toBeNull();
  // Unused bits non-zero in last digit ('B' = 1 with 2 padding chars, 'B' = 1 with 1 padding char).
  expect(decodeXmlBase64("QB==")).toBeNull();
  expect(decodeXmlBase64("QUB=")).toBeNull();
});

test("parseXml extracts and restores large 20 MB base64 nodes without backtracking regexes", () => {
  const blob = "QUJD".repeat(5 * 1024 * 1024);
  const start = performance.now();
  const parsed = parseXml(`<r><dmSignature>\n  ${blob}\n</dmSignature><meta>ok</meta></r>`);
  const decoded = decodeXmlBase64(field(childNode(parsed, "r"), "dmSignature"));
  const elapsedMs = performance.now() - start;
  expect(decoded).not.toBeNull();
  expect(decoded!.byteLength).toBe(15 * 1024 * 1024);
  expect(elapsedMs).toBeLessThan(2000);
});
