import type { IsdsRequest, IsdsResponse, IsdsTransport } from "../src/index.js";

export const NS = "http://isds.czechpoint.cz/v20";

export function soapOk(operation: string, inner: string, statusTag: "dmStatus" | "dbStatus" = "dmStatus"): string {
  const prefix = statusTag === "dmStatus" ? "dm" : "db";
  return (
    `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<soap:Body><p:${operation}Response xmlns:p="${NS}">${inner}` +
    `<p:${statusTag}><p:${prefix}StatusCode>0000</p:${prefix}StatusCode><p:${prefix}StatusMessage>OK</p:${prefix}StatusMessage></p:${statusTag}>` +
    `</p:${operation}Response></soap:Body></soap:Envelope>`
  );
}

export function soapStatus(operation: string, code: string, message: string): string {
  return (
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
    `<p:${operation}Response xmlns:p="${NS}"><p:dmStatus><p:dmStatusCode>${code}</p:dmStatusCode>` +
    `<p:dmStatusMessage>${message}</p:dmStatusMessage></p:dmStatus></p:${operation}Response></soap:Body></soap:Envelope>`
  );
}

export type Recorded = { requests: IsdsRequest[]; transport: IsdsTransport };

export function recordingTransport(reply: (request: IsdsRequest) => IsdsResponse | Promise<IsdsResponse>): Recorded {
  const requests: IsdsRequest[] = [];
  const transport: IsdsTransport = async (request) => {
    requests.push(request);
    return reply(request);
  };
  return { requests, transport };
}

export const ok = (body: string): IsdsResponse => ({ status: 200, body });
