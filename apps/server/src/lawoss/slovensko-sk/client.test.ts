import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import {
  createApiToken,
  createSlovenskoSkClient,
  decodeObject,
  MAX_API_TOKEN_TTL_SECONDS,
  normalizeGatewayUrl,
  objectFileName,
  SlovenskoSkFailure,
  type EdeskObject,
} from './index.js';
import { loadSigningKey } from './api-token.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const identity = { sub: 'ico://sk/83130022', obo: '63c9fee6-33a7-43f9-8432-1e0fa6bffb55' };

type Seen = { method: string; path: string; contentType: string | null; accept: string | null; payload: Record<string, unknown> };

/** Verifies API tokens the way slovensko-sk-api does: RS256, exp at most five minutes ahead, single-use jti. */
const verifyToken = (authorization: string | null, usedJti: Set<string>): Record<string, unknown> | null => {
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
  const [header, payload, signature] = token.split('.');
  if (!header || !payload || !signature) return null;
  if (JSON.parse(Buffer.from(header, 'base64url').toString()).alg !== 'RS256') return null;
  if (!verify('sha256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'))) return null;
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>;
  const now = Date.now() / 1000;
  const exp = claims.exp;
  const jti = claims.jti;
  if (typeof exp !== 'number' || exp <= now || exp > now + 300) return null;
  if (typeof jti !== 'string' || !/^[0-9a-z\-_]{32,256}$/i.test(jti) || usedJti.has(jti)) return null;
  usedJti.add(jti);
  return claims;
};

const pdf = Buffer.from('%PDF-1.7 rozhodnutie');
const message = {
  id: 4898662475,
  class: 'EGOV_DOCUMENT',
  message_id: '7acc32dd-1586-4103-8634-ba0707820e2e',
  correlation_id: '8a6a31c1-0d54-46c8-aac1-12465162b913',
  reference_id: null,
  posp_id: 'Doc.GeneralAgendaFiction',
  posp_version: '1.5',
  sender_uri: 'ico://sk/00165000_10006',
  recipient_uri: 'ico://sk/83130022',
  type: 'Doc.GeneralAgendaFiction',
  subject: 'Rozhodnutie do vlastných rúk',
  sender_business_reference: null,
  recipient_business_reference: null,
  objects: [
    { id: 'a8529890-258c-4be8-8a71-28a66e523730', name: 'Všeobecná agenda', description: null, class: 'FORM', signed: false, mime_type: 'application/x-eform-xml', encoding: 'XML', content: '<GeneralAgenda>Ď</GeneralAgenda>' },
    { id: 'b8529890-258c-4be8-8a71-28a66e523731', name: '../Uznesenie', description: null, class: 'ATTACHMENT', signed: true, mime_type: 'application/pdf', encoding: 'Base64', content: pdf.toString('base64') },
  ],
  original_html: '<!DOCTYPE html>',
  original_xml: '<SKTalkMessage/>',
  delivered_at: '2026-12-10T11:49:43.357+01:00',
  delivery_notification: null,
  parse_error: false,
};

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => { server?.stop(true); server = undefined; });

const gateway = (respond: (path: string) => Response | Promise<Response>) => {
  const seen: Seen[] = [];
  const used = new Set<string>();
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async request => {
      const url = new URL(request.url);
      const payload = verifyToken(request.headers.get('authorization'), used);
      if (!payload) return Response.json({ message: 'Unauthorized' }, { status: 401 });
      seen.push({ method: request.method, path: url.pathname + url.search, contentType: request.headers.get('content-type'), accept: request.headers.get('accept'), payload });
      return respond(url.pathname + url.search);
    },
  });
  const client = createSlovenskoSkClient({ baseUrl: `http://127.0.0.1:${server.port}/brana`, identity, privateKeyPem, timeoutMs: 2000 });
  return { client, seen };
};

const failureCode = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { return error instanceof SlovenskoSkFailure ? error.code : 'other'; }
  return 'none';
};

describe('API token', () => {
  test('is accepted by a gateway-equivalent verifier, single use and short lived', () => {
    const key = loadSigningKey(privateKeyPem);
    const used = new Set<string>();
    const first = createApiToken(key, identity);
    const claims = verifyToken(`Bearer ${first}`, used);
    expect(claims?.sub).toBe(identity.sub);
    expect(claims?.obo).toBe(identity.obo);
    expect(verifyToken(`Bearer ${first}`, used)).toBeNull();
    expect(verifyToken(`Bearer ${createApiToken(key, identity)}`, used)).not.toBeNull();
  });

  test('refuses longer lifetimes, invalid identities and non-RSA keys', () => {
    const key = loadSigningKey(privateKeyPem);
    expect(() => createApiToken(key, identity, { ttlSeconds: MAX_API_TOKEN_TTL_SECONDS + 1 })).toThrow(SlovenskoSkFailure);
    expect(() => createApiToken(key, { sub: 'ico://sk/1', obo: 'nie-uuid' })).toThrow(SlovenskoSkFailure);
    expect(() => createApiToken(key, { sub: 'bez schemy' })).toThrow(SlovenskoSkFailure);
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => loadSigningKey(ec)).toThrow(SlovenskoSkFailure);
    expect(() => loadSigningKey('not a key')).toThrow(SlovenskoSkFailure);
  });
});

describe('gateway URL', () => {
  test('requires HTTPS outside loopback and refuses embedded credentials or query', () => {
    expect(normalizeGatewayUrl('https://brana.example.com/api').href).toBe('https://brana.example.com/api/');
    expect(normalizeGatewayUrl('http://127.0.0.1:3000').href).toBe('http://127.0.0.1:3000/');
    for (const bad of ['http://brana.example.com', 'https://u:p@brana.example.com', 'https://brana.example.com/?x=1', 'ftp://x', 'nie url']) {
      expect(() => normalizeGatewayUrl(bad)).toThrow(SlovenskoSkFailure);
    }
  });
});

describe('read-only eDesk client', () => {
  test('lists folders with a fresh token and no Content-Type on GET', async () => {
    const { client, seen } = gateway(() => Response.json([{ id: 53089851, parent_id: null, name: 'Inbox', system: true }]));
    expect(await client.listFolders()).toEqual([{ id: 53089851, parentId: null, name: 'Inbox', system: true }]);
    expect(await client.listFolders()).toHaveLength(1);
    expect(seen.map(s => s.path)).toEqual(['/brana/api/edesk/folders', '/brana/api/edesk/folders']);
    expect(seen.every(s => s.method === 'GET' && s.contentType === null && s.accept === 'application/json')).toBe(true);
    expect(seen[0]?.payload.jti).not.toBe(seen[1]?.payload.jti);
  });

  test('lists a folder page and validates paging bounds before any request', async () => {
    const { client, seen } = gateway(() => Response.json([{ id: 1, class: 'EGOV_DOCUMENT', message_id: 'm', correlation_id: 'c', subject: 'S', delivered_at: '2026-12-10T10:00:00Z' }]));
    expect((await client.listMessages(7, { page: 2, perPage: 20 }))[0]?.subject).toBe('S');
    expect(seen[0]?.path).toBe('/brana/api/edesk/folders/7/messages?page=2&per_page=20');
    expect(await failureCode(client.listMessages(7, { perPage: 5 }))).toBe('invalid_config');
    expect(await failureCode(client.listMessages(0))).toBe('invalid_config');
    expect(seen).toHaveLength(1);
  });

  test('returns a message whose objects decode to exact bytes and safe names', async () => {
    const { client } = gateway(() => Response.json(message));
    const result = await client.getMessage(4898662475);
    expect(result.subject).toBe('Rozhodnutie do vlastných rúk');
    const attachment = result.objects[1] as EdeskObject;
    const decoded = decodeObject(attachment);
    expect(decoded.bytes.equals(pdf)).toBe(true);
    expect(decoded.sha256).toBe(createHash('sha256').update(pdf).digest('hex'));
    expect(objectFileName(attachment, 1)).toBe('Uznesenie.pdf');
    expect(objectFileName(result.objects[0] as EdeskObject, 0)).toBe('Všeobecná agenda.xml');
    expect(decodeObject(result.objects[0] as EdeskObject).bytes.toString('utf8')).toBe('<GeneralAgenda>Ď</GeneralAgenda>');
  });

  test('maps gateway statuses to closed failure codes without leaking the body', async () => {
    for (const [status, code] of [[401, 'unauthorized'], [403, 'forbidden'], [404, 'not_found'], [408, 'gateway_unavailable'], [429, 'rate_limited'], [503, 'gateway_unavailable'], [400, 'invalid_response']] as const) {
      const { client } = gateway(() => Response.json({ message: 'tajny obsah' }, { status }));
      try { await client.listFolders(); throw new Error('expected failure'); } catch (error) {
        expect(error instanceof SlovenskoSkFailure && error.code).toBe(code);
        expect(String(error)).not.toContain('tajny');
      }
      server?.stop(true);
    }
  });

  test('refuses malformed JSON, schema drift, malformed Base64 and oversized bodies', async () => {
    expect(await failureCode(gateway(() => new Response('{')).client.listFolders())).toBe('invalid_response');
    server?.stop(true);
    expect(await failureCode(gateway(() => Response.json([{ id: 'x', name: 'Inbox', system: true }])).client.listFolders())).toBe('invalid_response');
    server?.stop(true);
    const big = JSON.stringify([{ id: 1, parent_id: null, name: 'x'.repeat(5 * 1024 * 1024), system: true }]);
    expect(await failureCode(gateway(() => new Response(big)).client.listFolders())).toBe('body_too_large');
    expect(() => decodeObject({ ...(message.objects[1] as unknown as EdeskObject), encoding: 'Base64', content: '%%%' })).toThrow(SlovenskoSkFailure);
  });

  test('never follows a redirect that could forward the bearer token', async () => {
    const { client } = gateway(() => new Response(null, { status: 302, headers: { location: 'https://utocnik.example.com/' } }));
    expect(await failureCode(client.listFolders())).toBe('network');
  });

  test('distinguishes a timeout from caller cancellation', async () => {
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Promise<Response>(() => undefined) });
    const slow = createSlovenskoSkClient({ baseUrl: `http://127.0.0.1:${server.port}`, identity, privateKeyPem, timeoutMs: 100 });
    expect(await failureCode(slow.listFolders())).toBe('timeout');
    const patient = createSlovenskoSkClient({ baseUrl: `http://127.0.0.1:${server.port}`, identity, privateKeyPem, timeoutMs: 5000 });
    const controller = new AbortController();
    const pending = patient.listFolders(controller.signal);
    controller.abort();
    expect(await failureCode(pending)).toBe('cancelled');
  });
});

describe('object file names', () => {
  const object = (name: string | null, mimeType = 'application/pdf') => ({ ...(message.objects[1] as unknown as EdeskObject), name, mimeType });
  test('strip path separators, control characters and Windows reserved names', () => {
    expect(objectFileName(object('..\\..\\x/y'), 0)).toBe('x y.pdf');
    expect(objectFileName(object('CON'), 0)).toBe('_CON.pdf');
    expect(objectFileName(object(null), 2)).toBe('priloha 3.pdf');
    expect(objectFileName(object('rozsudok.PDF'), 0)).toBe('rozsudok.PDF');
    expect(objectFileName(object('data', 'application/octet-stream'), 0)).toBe('data');
  });
});
