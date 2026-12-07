# @legalwork/isds

Typed client for the Czech ISDS (datove schranky) SOAP API v20. Pure library: no server, UI or filesystem access. Credentials live in the client closure and are never logged or serialised.

```ts
import { createIsdsClient, parseDataBoxId, parseZfo } from "@legalwork/isds";

const client = createIsdsClient({ environment: "test", username, password });
const { messages, nextOffset } = await client.listMessages({ direction: "received", limit: 50 });
```

The production service uses `ws1.datovka.gov.cz` and the public test service uses `ws1.datovka-test.gov.cz`. Service paths are declared in `src/endpoints.ts`. [ISDS service definitions](https://www.datovka.gov.cz/static/wsdl/v20/dm_operations.wsdl)

## Operations

- `ownerInfo()` returns the own box id and name (`GetOwnerInfoFromLogin`), used as the connection test.
- `listMessages({ direction, from, to, offset, limit })` pages received or sent messages. `offset` counts skipped records and `nextOffset` is `null` on the last page.
- `downloadSignedMessage(id, direction)` and `downloadSignedDeliveryInfo(id)` return ZFO bytes.
- `markDownloaded(id)`.
- `findDataBox({ dbId, ic, name, type })`.
- `createMessage(input)` sends a message and returns its id. The first file is `main`, the rest `enclosure`.
- `parseZfo(bytes)` unwraps a ZFO (CMS SignedData, BER or DER) into the envelope, delivery events and files.

Failures throw `IsdsFailure` whose `detail` is a discriminated union (`auth`, `password_expired`, `not_found`, `http`, `isds`, `network`, `malformed_response`, `too_large`, `invalid_input`, and `not_cms` / `invalid_zfo` from `parseZfo`).

## Limits and decisions

- ZFO signatures are not verified in v1. `parseZfo` always returns `signatureVerified: false`.
- Messages are capped at 20 MB. Large-volume messages (50 MB) are not supported. The default transport stops reading a response after `MAX_RESPONSE_BYTES` (48 MB) and fails with `too_large`; `createFetchTransport(limit)` sets another bound.
- Sendable file types follow vyhlaska 194/2009 Sb. (`ATTACHMENT_FORMATS`). Entries with `source: "unverified"` are accepted but not confirmed against the decree.
- Received file names are untrusted. `parseZfo` returns a sanitised `name` and the sender's `originalName`.
- The transport is injectable (`transport` option) and defaults to `fetch` with a 30 s timeout and no redirects.

## Smoke test against a real server

`scripts/smoke.ts` runs a read-only check (owner info, received and sent lists, the newest received ZFO and its delivery receipt in memory, FindDataBox for the sender of a received message and for the own box, which ISDS may refuse with 0009 for a natural person) and prints only types, counts, sizes and masked ids. Copy `.env.example` to `.env.smoke` (ignored by git, `chmod 600`), fill in the username and password, then run `pnpm --filter @legalwork/isds smoke`.

Signing in delivers waiting messages (section 17(3) of Act 300/2008 Coll.), so deadlines start. Prefer a czebox test account.

## Development

```sh
pnpm --filter @legalwork/isds typecheck
pnpm --filter @legalwork/isds test
pnpm --filter @legalwork/isds build
```
