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

/** A request as the test sees it: a streamed body (a large-volume upload) is read into one string first. */
export type RecordedRequest = Omit<IsdsRequest, "body"> & { body: string; streamed: boolean };
export type Recorded = { requests: RecordedRequest[]; transport: IsdsTransport };

export function recordingTransport(reply: (request: RecordedRequest) => IsdsResponse | Promise<IsdsResponse>): Recorded {
  const requests: RecordedRequest[] = [];
  const transport: IsdsTransport = async (request) => {
    const streamed = typeof request.body !== "string";
    const body = typeof request.body === "string" ? request.body : await new Response(request.body).text();
    const recorded = { ...request, body, streamed };
    requests.push(recorded);
    return reply(recorded);
  };
  return { requests, transport };
}

export const ok = (body: string): IsdsResponse => ({ status: 200, body });
