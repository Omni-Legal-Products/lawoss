import { ISDS_NAMESPACE } from "./endpoints.js";
import { classifyStatus, fail } from "./errors.js";
import { type XmlNode, childNode, field, parseXml } from "./xml.js";

export function buildEnvelope(operation: string, innerXml: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:v20="${ISDS_NAMESPACE}"` +
    ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<soapenv:Header/><soapenv:Body><v20:${operation}>${innerXml}</v20:${operation}></soapenv:Body>` +
    `</soapenv:Envelope>`
  );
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
    return fail({
      kind: "soap_fault",
      code: field(soapFault, "faultcode") ?? "Fault",
      message: field(soapFault, "faultstring") ?? "SOAP Fault",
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
