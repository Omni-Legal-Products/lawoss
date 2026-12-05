import { fail } from "./errors.js";

export type IsdsRequest = {
  readonly url: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
};

export type IsdsResponse = { readonly status: number; readonly body: string };

export type IsdsTransport = (request: IsdsRequest) => Promise<IsdsResponse>;

export const DEFAULT_TIMEOUT_MS = 30_000;

// A 20 MB message arrives base64-encoded inside the SOAP body; anything larger is a large-volume
// message this client does not support, so the read stops instead of buffering it.
export const MAX_RESPONSE_BYTES = 48 * 1024 * 1024;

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
    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal: request.signal,
      redirect: "error",
    });
    return { status: response.status, body: await readBoundedText(response, limitBytes) };
  };
}

export const fetchTransport: IsdsTransport = createFetchTransport();
