import type { KeyObject } from 'node:crypto';
import { createApiToken, loadSigningKey, validateIdentity, type ApiTokenIdentity } from './api-token.js';
import { failureForStatus, SlovenskoSkFailure } from './errors.js';
import { parseFolders, parseHeaders, parseMessage, type EdeskFolder, type EdeskHeader, type EdeskMessage } from './model.js';

export type SlovenskoSkClientConfig = {
  /** Base URL of a slovensko-sk-api compatible gateway. HTTPS, or HTTP only on loopback. */
  readonly baseUrl: string;
  readonly identity: ApiTokenIdentity;
  readonly privateKeyPem: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxListBytes?: number;
  readonly maxMessageBytes?: number;
};

export type ListMessagesOptions = { readonly page?: number; readonly perPage?: number; readonly signal?: AbortSignal };

/**
 * Read-only eDesk client. It deliberately has no move, delete, delivery-note authorization or submission:
 * those change the mailbox or start legal deadlines and belong behind a native lawyer confirmation.
 */
export type SlovenskoSkClient = {
  readonly listFolders: (signal?: AbortSignal) => Promise<EdeskFolder[]>;
  readonly listMessages: (folderId: number, options?: ListMessagesOptions) => Promise<EdeskHeader[]>;
  readonly getMessage: (messageId: number, signal?: AbortSignal) => Promise<EdeskMessage>;
};

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_LIST_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const normalizeGatewayUrl = (value: string): URL => {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new SlovenskoSkFailure('invalid_config'); }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) throw new SlovenskoSkFailure('invalid_config');
  if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`;
  return url;
};

const positive = (value: number, max: number): number => {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new SlovenskoSkFailure('invalid_config');
  return value;
};

const readBounded = async (response: Response, maxBytes: number): Promise<Uint8Array> => {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new SlovenskoSkFailure('body_too_large');
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new SlovenskoSkFailure('body_too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
};

const transportFailure = (error: unknown, timedOut: boolean, signal?: AbortSignal): SlovenskoSkFailure => {
  if (error instanceof SlovenskoSkFailure) return error;
  if (timedOut) return new SlovenskoSkFailure('timeout');
  if (signal?.aborted) return new SlovenskoSkFailure('cancelled');
  return new SlovenskoSkFailure('network');
};

export const createSlovenskoSkClient = (config: SlovenskoSkClientConfig): SlovenskoSkClient => {
  const base = normalizeGatewayUrl(config.baseUrl);
  const identity = validateIdentity(config.identity);
  const key: KeyObject = loadSigningKey(config.privateKeyPem);
  const doFetch = config.fetch ?? fetch;
  const timeoutMs = positive(config.timeoutMs ?? DEFAULT_TIMEOUT_MS, 600_000);
  const maxListBytes = positive(config.maxListBytes ?? DEFAULT_MAX_LIST_BYTES, 1024 * 1024 * 1024);
  const maxMessageBytes = positive(config.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES, 1024 * 1024 * 1024);

  const getJson = async (path: string, maxBytes: number, signal?: AbortSignal): Promise<unknown> => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      // GET carries no Content-Type: the gateway refuses a redundant one.
      const response = await doFetch(new URL(path, base), {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${createApiToken(key, identity)}` },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw failureForStatus(response.status);
      }
      const bytes = await readBounded(response, maxBytes);
      try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new SlovenskoSkFailure('invalid_response'); }
    } catch (error) {
      throw transportFailure(error, timedOut, signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };

  return {
    listFolders: async signal => parseFolders(await getJson('api/edesk/folders', maxListBytes, signal)),
    listMessages: async (folderId, options = {}) => {
      const page = positive(options.page ?? 1, 1_000_000);
      const perPage = positive(options.perPage ?? 50, 5000);
      if (perPage < 10) throw new SlovenskoSkFailure('invalid_config');
      const path = `api/edesk/folders/${positive(folderId, Number.MAX_SAFE_INTEGER)}/messages?page=${page}&per_page=${perPage}`;
      return parseHeaders(await getJson(path, maxListBytes, options.signal));
    },
    getMessage: async (messageId, signal) =>
      parseMessage(await getJson(`api/edesk/messages/${positive(messageId, Number.MAX_SAFE_INTEGER)}`, maxMessageBytes, signal)),
  };
};
