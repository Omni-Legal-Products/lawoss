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
- `createMessage` sends an ordinary message up to 20 MB (`MAX_MESSAGE_BYTES`). Above that, up to 100 MB and 100 files (`MAX_BIG_MESSAGE_BYTES`, `MAX_BIG_MESSAGE_FILES`), it sends a large-volume message (VoDZ):
  - each attachment is uploaded on its own with `UploadAttachment` to the SOAP 1.2 service `ws2…/DS/vodz` (`VODZ_BASE_URLS`), name and password as on ws1;
  - the base64 body is streamed in 768 kB slices;
  - `CreateBigMessage` then refers to the uploads by `dmAttID` and both hashes.
  The optional `beforeCreate` hook runs right before the creating request, so a caller can tell an upload failure (nothing sent) from a failure after dispatch.
- `downloadSignedMessage` falls back to `SignedBigMessageDownload` / `SignedSentBigMessageDownload` when ISDS answers 1281 for a VoDZ.
- `listMessages` marks `largeVolume` (`dmVODZ`) and `messageType` (`dmType`). `createMessage` accepts `messageType` `I` (initiating postal message, needs `senderRefNumber`), `O` (reply, needs `recipientRefNumber`) or `E` (paid from credit), and `legalTitle`.
- Response reads stop at `MAX_RESPONSE_BYTES` (48 MB) and fail with `too_large`. VoDZ operations allow `MAX_BIG_RESPONSE_BYTES` (160 MB) and `DEFAULT_LARGE_TIMEOUT_MS` (330 s, ISDS scans uploads for viruses).
- Measured on 2026-12-08 in Node 24 with a fake transport: sending 2 × 50 MB peaked at 265 MB RSS. The process held 116 MB before the send, including the 100 MB of attachments.
- Sources: the DIA manual „WS manipulace s datovými zprávami“ 3.61 (chap. 1.10, 2.3, 2.4) and dmBaseTypes.xsd/dm_VoDZ.wsdl v20. libdatovka (LGPL-3.0) and tomas-kulhanek/czech-data-box (MIT) confirmed the endpoint and attribute names; no code was copied.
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
