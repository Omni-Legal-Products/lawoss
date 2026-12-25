import { ISDS_NAMESPACE } from "./endpoints.js";
import { classifyStatus, fail } from "./errors.js";
import { type XmlNode, childNode, field, parseXml } from "./xml.js";

const SOAP_11 = "http://schemas.xmlsoap.org/soap/envelope/";
const SOAP_12 = "http://www.w3.org/2003/05/soap-envelope";

/** The envelope around one operation, split where its body goes so a large body can be streamed between the halves. */
export function envelopeParts(operation: string, soap12 = false): { head: string; tail: string } {
  return {
    head:
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<soapenv:Envelope xmlns:soapenv="${soap12 ? SOAP_12 : SOAP_11}" xmlns:v20="${ISDS_NAMESPACE}"` +
      ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
      `<soapenv:Header/><soapenv:Body><v20:${operation}>`,
    tail: `</v20:${operation}></soapenv:Body></soapenv:Envelope>`,
  };
}

export function buildEnvelope(operation: string, innerXml: string, soap12 = false): string {
  const { head, tail } = envelopeParts(operation, soap12);
  return head + innerXml + tail;
}

export function element(name: string, value: string): string {
  return `<v20:${name}>${value}</v20:${name}>`;
}

/** An element the schema requires but whose value is absent, as libisds sends it. */
export function nil(name: string): string {
  return `<v20:${name} xsi:nil="true"/>`;
}

export function parseResponse(operation: string, status: number, body: string): XmlNode {
  if (status === 401) return fail({ kind: "auth" });
  const isXml = body.trimStart().startsWith("<");
  if (status !== 200 && !(status === 500 && isXml)) return fail({ kind: "http", status });

  const envelope = childNode(parseXml(body), "Envelope");
  const soapBody = childNode(envelope, "Body");
  if (soapBody === undefined) {
    return fail({ kind: "malformed_response", message: "Response has no SOAP Body" });
  }

  const soapFault = childNode(soapBody, "Fault");
  if (soapFault !== undefined) {
    // SOAP 1.2 (the VoDZ service) nests the code and text under Code/Value and Reason/Text.
    return fail({
      kind: "soap_fault",
      code: field(soapFault, "faultcode") ?? field(childNode(soapFault, "Code"), "Value") ?? "Fault",
      message: field(soapFault, "faultstring") ?? field(childNode(soapFault, "Reason"), "Text") ?? "SOAP Fault",
    });
  }
  if (status !== 200) return fail({ kind: "http", status });

  const result = childNode(soapBody, `${operation}Response`);
  if (result === undefined) {
    return fail({ kind: "malformed_response", message: `Response has no ${operation}Response` });
  }

  const statusNode = childNode(result, "dmStatus") ?? childNode(result, "dbStatus");
  const code = field(statusNode, "dmStatusCode") ?? field(statusNode, "dbStatusCode");
  if (code === undefined) {
    return fail({ kind: "malformed_response", message: "Response has no ISDS status" });
  }
  if (code !== "0000") {
    const message = field(statusNode, "dmStatusMessage") ?? field(statusNode, "dbStatusMessage") ?? "";
    return fail(classifyStatus(code, message));
  }
  return result;
}
