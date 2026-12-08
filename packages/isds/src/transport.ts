import { fail } from "./errors.js";

export type IsdsRequest = {
  readonly url: string;
  /** A string, or a stream for a large attachment that should not be held as one base64 string. */
  readonly body: string | ReadableStream<Uint8Array>;
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
};

export type IsdsResponse = { readonly status: number; readonly body: string };

export type IsdsTransport = (request: IsdsRequest) => Promise<IsdsResponse>;

export const DEFAULT_TIMEOUT_MS = 30_000;

// A 20 MB message arrives base64-encoded inside the SOAP body; the read stops instead of buffering more.
export const MAX_RESPONSE_BYTES = 48 * 1024 * 1024;
/** A signed large-volume message: 100 MB of attachments, base64-encoded, plus the signature and envelope. */
export const MAX_BIG_RESPONSE_BYTES = 160 * 1024 * 1024;

export async function readBoundedText(response: Response, limitBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limitBytes) {
    await response.body?.cancel();
    return fail({ kind: "too_large", limitBytes });
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  // Appending keeps one growing string; collecting parts and joining them held the response twice.
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limitBytes) {
      await reader.cancel();
      return fail({ kind: "too_large", limitBytes });
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export function createFetchTransport(limitBytes = MAX_RESPONSE_BYTES): IsdsTransport {
  return async (request) => {
    // A streamed body needs half-duplex in Node and Bun; the property is not in every RequestInit typing.
    const init = { method: "POST", headers: request.headers, body: request.body, signal: request.signal, redirect: "error" as const, duplex: "half" };
    const response = await fetch(request.url, init);
    return { status: response.status, body: await readBoundedText(response, limitBytes) };
  };
}

export const fetchTransport: IsdsTransport = createFetchTransport();
