import { describe, expect, test } from "bun:test";
import * as asn1js from "asn1js";
import {
  AlgorithmIdentifier,
  Attribute,
  AttributeTypeAndValue,
  Certificate,
  ContentInfo,
  EncapsulatedContentInfo,
  IssuerAndSerialNumber,
  SignedAndUnsignedAttributes,
  SignedData,
  SignerInfo,
  getCrypto,
  setEngine,
  CryptoEngine,
} from "pkijs";
import { IsdsFailure, parseZfo } from "../src/index.js";

const PKCS7_DATA = "1.2.840.113549.1.7.1";

const messageXml = (files: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><q:MessageDownloadResponse xmlns:q="http://isds.czechpoint.cz/v20/SignedMessage" xmlns:p="http://isds.czechpoint.cz/v20">` +
  `<q:dmReturnedMessage><p:dmDm><p:dmID>9001</p:dmID><p:dbIDSender>snd0001</p:dbIDSender><p:dmSender>Soud Testovaci</p:dmSender>` +
  `<p:dbIDRecipient>rcp0002</p:dbIDRecipient><p:dmRecipient>Advokat Test</p:dmRecipient><p:dmAnnotation>Usneseni v ceske vec</p:dmAnnotation>` +
  `<p:dmSenderRefNumber>10 C 1/2026</p:dmSenderRefNumber><p:dmDeliveryTime>2026-04-01T09:00:00.000+02:00</p:dmDeliveryTime>` +
  `<p:dmFiles>${files}</p:dmFiles></p:dmDm></q:dmReturnedMessage></q:MessageDownloadResponse>`;

const file = (name: string, content: string, mime = "application/pdf") =>
  `<p:dmFile dmMimeType="${mime}" dmFileMetaType="main" dmFileDescr="${name}"><p:dmEncodedContent>${Buffer.from(content).toString("base64")}</p:dmEncodedContent></p:dmFile>`;

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

async function signedZfo(xml: string): Promise<Uint8Array> {
  const crypto = globalThis.crypto;
  setEngine("bun", new CryptoEngine({ name: "bun", crypto, subtle: crypto.subtle }));
  const engine = getCrypto(true);
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);

  const cert = new Certificate();
  cert.version = 2;
  cert.serialNumber = new asn1js.Integer({ value: 1 });
  const name = new AttributeTypeAndValue({ type: "2.5.4.3", value: new asn1js.Utf8String({ value: "Test Signer" }) });
  cert.issuer.typesAndValues.push(name);
  cert.subject.typesAndValues.push(name);
  cert.notBefore.value = new Date(Date.now() - 60_000);
  cert.notAfter.value = new Date(Date.now() + 3_600_000);
  await cert.subjectPublicKeyInfo.importKey(keys.publicKey);
  await cert.sign(keys.privateKey, "SHA-256");

  const content = new TextEncoder().encode(xml);
  const signedData = new SignedData({
    version: 1,
    encapContentInfo: new EncapsulatedContentInfo({
      eContentType: PKCS7_DATA,
      eContent: new asn1js.OctetString({ valueHex: toBuffer(content) }),
    }),
    signerInfos: [
      new SignerInfo({
        version: 1,
        sid: new IssuerAndSerialNumber({ issuer: cert.issuer, serialNumber: cert.serialNumber }),
      }),
    ],
    certificates: [cert],
  });
  const digest = await engine?.digest({ name: "SHA-256" }, toBuffer(content));
  signedData.digestAlgorithms = [new AlgorithmIdentifier({ algorithmId: "2.16.840.1.101.3.4.2.1" })];
  const signer = signedData.signerInfos[0];
  if (signer === undefined || digest === undefined) throw new Error("fixture setup failed");
  signer.digestAlgorithm = new AlgorithmIdentifier({ algorithmId: "2.16.840.1.101.3.4.2.1" });
  signer.signedAttrs = new SignedAndUnsignedAttributes({
    type: 0,
    attributes: [
      new Attribute({ type: "1.2.840.113549.1.9.3", values: [new asn1js.ObjectIdentifier({ value: PKCS7_DATA })] }),
      new Attribute({ type: "1.2.840.113549.1.9.4", values: [new asn1js.OctetString({ valueHex: digest })] }),
    ],
  });
  await signedData.sign(keys.privateKey, 0, "SHA-256");
  const info = new ContentInfo({ contentType: "1.2.840.113549.1.7.2", content: signedData.toSchema(true) });
  return new Uint8Array(info.toSchema().toBER());
}

const concat = (...parts: number[][]): number[] => parts.flat();
const indefinite = (tag: number, ...children: number[][]): number[] => concat([tag, 0x80], ...children, [0, 0]);
const der = (tag: number, body: number[]): number[] => concat([tag, body.length], body);

// Hand-built BER as ISDS emits it: indefinite lengths and a constructed, chunked OCTET STRING.
function berZfo(xml: string): Uint8Array {
  const data = Array.from(new TextEncoder().encode(xml));
  const chunk = (bytes: number[]) => {
    if (bytes.length >= 128) throw new Error("fixture chunk must stay short");
    return der(0x04, bytes);
  };
  const chunks: number[][] = [];
  for (let i = 0; i < data.length; i += 100) chunks.push(chunk(data.slice(i, i + 100)));
  const dataOid = der(0x06, [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01]);
  const signedOid = der(0x06, [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02]);
  const encap = indefinite(0x30, dataOid, indefinite(0xa0, indefinite(0x24, ...chunks)));
  const signedData = indefinite(0x30, der(0x02, [1]), der(0x31, []), encap, der(0x31, []));
  return new Uint8Array(indefinite(0x30, signedOid, indefinite(0xa0, signedData)));
}

// Definite lengths of any size, for fixtures larger than the short-form helper above allows.
function derLong(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const content = Buffer.concat(parts);
  const length: number[] = [];
  for (let rest = content.length; rest > 0; rest = Math.floor(rest / 256)) length.unshift(rest % 256);
  const head = content.length < 0x80 ? [content.length] : [0x80 | length.length, ...length];
  return Buffer.concat([Buffer.from([tag, ...head]), content]);
}

function largeZfo(xml: string, chunkBytes?: number): Uint8Array {
  const data = Buffer.from(xml, "utf8");
  const octets = chunkBytes === undefined ? derLong(0x04, data)
    : derLong(0x24, ...Array.from({ length: Math.ceil(data.length / chunkBytes) }, (_, i) => derLong(0x04, data.subarray(i * chunkBytes, (i + 1) * chunkBytes))));
  const oid = (bytes: number[]) => Buffer.from([0x06, bytes.length, ...bytes]);
  const encap = derLong(0x30, oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01]), derLong(0xa0, octets));
  const signedData = derLong(0x30, Buffer.from([0x02, 0x01, 0x01]), derLong(0x31), encap, derLong(0x31));
  return derLong(0x30, oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02]), derLong(0xa0, signedData));
}

describe("parseZfo", () => {
  test("round-trips a signed message with two files", async () => {
    const xml = messageXml(file("rozsudek.pdf", "PDF-1") + file("priloha.txt", "hello", "text/plain"));
    const parsed = parseZfo(await signedZfo(xml));
    expect(parsed.kind).toBe("message");
    expect(parsed.signatureVerified).toBe(false);
    expect(parsed.envelope).toMatchObject({
      id: "9001",
      senderBoxId: "snd0001",
      senderName: "Soud Testovaci",
      annotation: "Usneseni v ceske vec",
      senderRefNumber: "10 C 1/2026",
    });
    expect(parsed.files.map((f) => [f.name, f.mimeType, Buffer.from(f.bytes).toString()])).toEqual([
      ["rozsudek.pdf", "application/pdf", "PDF-1"],
      ["priloha.txt", "text/plain", "hello"],
    ]);
  });

  test("sanitises hostile and duplicate attachment names", async () => {
    const xml = messageXml(file("../../evil.pdf", "a") + file("evil.pdf", "b") + file("", "c"));
    const parsed = parseZfo(await signedZfo(xml));
    expect(parsed.files.map((f) => f.name)).toEqual(["evil.pdf", "evil (2).pdf", "attachment_2"]);
    expect(parsed.files[0]?.originalName).toBe("../../evil.pdf");
  });

  test("reports a damaged attachment and extracts the adjacent line-wrapped attachment intact", async () => {
    const attachment = (name: string, encoded: string) =>
      `<p:dmFile dmFileDescr="${name}"><p:dmEncodedContent>${encoded}</p:dmEncodedContent></p:dmFile>`;
    const xml = messageXml(attachment("damaged.pdf", "SGVs!G8=") + attachment("letter.txt", "aG Vs\r\n bG8="));
    const parsed = parseZfo(await signedZfo(xml));
    expect(parsed.unreadableFiles).toEqual(["damaged.pdf"]);
    expect(parsed.files.map(f => [f.name, Buffer.from(f.bytes).toString()])).toEqual([["letter.txt", "hello"]]);
  });

  test("handles a single file and reports files without content", async () => {
    const xml = messageXml(file("one.pdf", "x") + `<p:dmFile dmFileDescr="empty.pdf" dmMimeType="application/pdf"/>`);
    const parsed = parseZfo(await signedZfo(xml));
    expect(parsed.files.map((f) => f.name)).toEqual(["one.pdf"]);
    expect(parsed.unreadableFiles).toEqual(["empty.pdf"]);
  });

  test("reads BER with indefinite lengths and chunked content", () => {
    const parsed = parseZfo(berZfo(messageXml(file("ber.pdf", "from-ber"))));
    expect(parsed.files.map((f) => Buffer.from(f.bytes).toString())).toEqual(["from-ber"]);
    expect(String(parsed.envelope.id)).toBe("9001");
  });

  test("parses a delivery info document with events", async () => {
    const xml =
      `<q:GetDeliveryInfoResponse xmlns:q="http://isds.czechpoint.cz/v20/SignedDeliveryInfo" xmlns:p="http://isds.czechpoint.cz/v20">` +
      `<q:dmDelivery><p:dmDm><p:dmID>9001</p:dmID><p:dmAnnotation>Vec</p:dmAnnotation></p:dmDm>` +
      `<p:dmEvents><p:dmEvent><p:dmEventTime>2026-04-01T09:00:00.000+02:00</p:dmEventTime><p:dmEventDescr>EV5: dodana</p:dmEventDescr></p:dmEvent>` +
      `<p:dmEvent><p:dmEventTime>2026-04-02T09:00:00.000+02:00</p:dmEventTime><p:dmEventDescr>EV11: prihlaseni</p:dmEventDescr></p:dmEvent></p:dmEvents>` +
      `</q:dmDelivery></q:GetDeliveryInfoResponse>`;
    const parsed = parseZfo(await signedZfo(xml));
    expect(parsed.kind).toBe("delivery_info");
    expect(parsed.events.map((e) => e.description)).toEqual(["EV5: dodana", "EV11: prihlaseni"]);
    expect(parsed.files).toEqual([]);
    expect(parsed.hash).toBeNull();
    expect(parsed.hasTimestamp).toBe(false);
  });

  test("parses dmHash and dmQTimestamp on delivery_info and message ZFOs", async () => {
    const deliveryXml =
      `<q:GetDeliveryInfoResponse xmlns:q="http://isds.czechpoint.cz/v20/SignedDeliveryInfo" xmlns:p="http://isds.czechpoint.cz/v20">` +
      `<q:dmDelivery><p:dmDm><p:dmID>9002</p:dmID><p:dmAnnotation>Vec</p:dmAnnotation></p:dmDm>` +
      `<p:dmHash algorithm="SHA-256">47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=</p:dmHash>` +
      `<p:dmQTimestamp>MIIBase64Timestamp==</p:dmQTimestamp>` +
      `<p:dmEvents><p:dmEvent><p:dmEventTime>2026-04-01T09:00:00.000+02:00</p:dmEventTime><p:dmEventDescr>Dodána</p:dmEventDescr></p:dmEvent></p:dmEvents>` +
      `</q:dmDelivery></q:GetDeliveryInfoResponse>`;
    const parsedDelivery = parseZfo(await signedZfo(deliveryXml));
    expect(parsedDelivery.hash).toEqual({
      algorithm: "SHA-256",
      value: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    });
    expect(parsedDelivery.hasTimestamp).toBe(true);

    const msgXml =
      `<q:MessageDownloadResponse xmlns:q="http://isds.czechpoint.cz/v20/message" xmlns:p="http://isds.czechpoint.cz/v20">` +
      `<q:dmReturnedMessage><p:dmDm><p:dmID>9002</p:dmID><p:dmAnnotation>Vec</p:dmAnnotation>` +
      `<p:dmFiles><p:dmFile dmFileDescr="a.pdf"><p:dmEncodedContent>JVBERg==</p:dmEncodedContent></p:dmFile></p:dmFiles></p:dmDm>` +
      `<p:dmHash algorithm="SHA-256">abc123==</p:dmHash>` +
      `</q:dmReturnedMessage></q:MessageDownloadResponse>`;
    const parsedMessage = parseZfo(await signedZfo(msgXml));
    expect(parsedMessage.hash).toEqual({ algorithm: "SHA-256", value: "abc123==" });
    expect(parsedMessage.hasTimestamp).toBe(false);
  });

  test("reads a message near the 20 MB limit, whose ZFO is larger than 16 MiB", () => {
    const size = 19 * 1024 * 1024;
    const zfo = largeZfo(messageXml(file("velka.pdf", "A".repeat(size))));
    expect(zfo.byteLength).toBeGreaterThan(16 * 1024 * 1024);
    expect(parseZfo(zfo).files.map((f) => [f.name, f.bytes.byteLength])).toEqual([["velka.pdf", size]]);
  });

  test("reads BER content split into many small chunks", () => {
    const parsed = parseZfo(largeZfo(messageXml(file("chunky.pdf", "x".repeat(1_500_000))), 100));
    expect(parsed.files.map((f) => f.bytes.byteLength)).toEqual([1_500_000]);
  });

  test("reads the largest ZFO a capped response can carry, chunked by 1000 bytes like ISDS writes it", () => {
    const parsed = parseZfo(largeZfo(messageXml(file("velky.pdf", "x".repeat(26_000_000))), 1000));
    expect(parsed.files.map((f) => f.bytes.byteLength)).toEqual([26_000_000]);
  }, 60_000);

  test("refuses content split into tiny parts instead of holding an object per byte", () => {
    try {
      parseZfo(largeZfo(messageXml(file("drobne.pdf", "x".repeat(300_000))), 1));
      throw new Error("expected failure");
    } catch (error) {
      expect(error instanceof IsdsFailure && error.detail.kind).toBe("not_cms");
    }
  });

  test("reads a ZFO handed over as a view into a larger buffer", () => {
    const zfo = largeZfo(messageXml(file("view.pdf", "in-view")));
    const view = Buffer.concat([Buffer.from([1, 2, 3]), zfo, Buffer.from([4])]).subarray(3, 3 + zfo.byteLength);
    expect(parseZfo(view).files.map((f) => Buffer.from(f.bytes).toString())).toEqual(["in-view"]);
  });

  test("rejects input that is not CMS", () => {
    for (const bytes of [new TextEncoder().encode("<xml/>"), new Uint8Array(), new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x05])]) {
      try {
        parseZfo(bytes);
        throw new Error("expected failure");
      } catch (error) {
        expect(error instanceof IsdsFailure && error.detail.kind).toBe("not_cms");
      }
    }
  });

  test("rejects CMS whose payload has no message", async () => {
    try {
      parseZfo(await signedZfo("<root><unrelated/></root>"));
      throw new Error("expected failure");
    } catch (error) {
      expect(error instanceof IsdsFailure && error.detail.kind).toBe("invalid_zfo");
    }
  });
});
