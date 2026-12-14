import { createPrivateKey, randomUUID, sign, type KeyObject } from 'node:crypto';
import { SlovenskoSkFailure } from './errors.js';

/** slovensko-sk-api rejects API tokens that expire later than five minutes from now. */
export const MAX_API_TOKEN_TTL_SECONDS = 300;
const DEFAULT_TTL_SECONDS = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBJECT = /^[a-z]+:\/\/[^\s]{1,250}$/i;

export type ApiTokenIdentity = {
  /** Technical account or integrator subject, for example `ico://sk/12345678`. */
  readonly sub: string;
  /** UPVS identity (UUID) of the mailbox owner when the integrator acts on behalf of a lawyer. */
  readonly obo?: string;
};

export type ApiTokenOptions = {
  readonly nowSeconds?: number;
  readonly ttlSeconds?: number;
  readonly jti?: string;
};

const base64url = (value: string | Buffer): string => Buffer.from(value).toString('base64url');

export const loadSigningKey = (privateKeyPem: string): KeyObject => {
  try {
    const key = createPrivateKey(privateKeyPem);
    if (key.asymmetricKeyType !== 'rsa') throw new SlovenskoSkFailure('invalid_config');
    return key;
  } catch {
    throw new SlovenskoSkFailure('invalid_config');
  }
};

export const validateIdentity = (identity: ApiTokenIdentity): ApiTokenIdentity => {
  if (!SUBJECT.test(identity.sub)) throw new SlovenskoSkFailure('invalid_config');
  if (identity.obo !== undefined && !UUID.test(identity.obo)) throw new SlovenskoSkFailure('invalid_config');
  return identity;
};

/** A single-use RS256 API token in the form slovensko-sk-api verifies (sub, optional obo, exp, jti). */
export const createApiToken = (key: KeyObject, identity: ApiTokenIdentity, options: ApiTokenOptions = {}): string => {
  validateIdentity(identity);
  const ttl = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_API_TOKEN_TTL_SECONDS) throw new SlovenskoSkFailure('invalid_config');
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const payload = {
    sub: identity.sub,
    ...(identity.obo ? { obo: identity.obo } : {}),
    exp: now + ttl,
    jti: options.jti ?? randomUUID(),
  };
  const input = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(payload))}`;
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
};
