import { type IsdsEnvironment, type OperationName, isVodzOperation, operationUrl } from "./endpoints.js";
import { IsdsFailure, fail } from "./errors.js";
import type { MessageId } from "./ids.js";
import * as ops from "./operations.js";
import { envelopeParts, parseResponse } from "./soap.js";
import { DEFAULT_TIMEOUT_MS, type IsdsTransport, MAX_BIG_RESPONSE_BYTES, createFetchTransport, fetchTransport } from "./transport.js";

export type IsdsClientOptions = {
  environment: IsdsEnvironment;
  username: string;
  password: string;
  transport?: IsdsTransport;
  timeoutMs?: number;
  /** Large-volume (VoDZ) operations: ISDS scans each upload for viruses for up to about 240 s. */
  largeTimeoutMs?: number;
};

export const DEFAULT_LARGE_TIMEOUT_MS = 330_000;
const BASE64_CHUNK = 3 * 256 * 1024;

/** The SOAP body as a stream: the bytes are base64-encoded in 768 kB slices, so no 133 MB string is ever built. */
function streamedBody(head: string, part: ops.StreamedBody, tail: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let offset = 0, started = false, finished = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!started) { started = true; controller.enqueue(encoder.encode(head + part.before)); return; }
      const bytes = part.base64Of;
      if (offset < bytes.byteLength) {
        const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK, bytes.byteLength));
        offset += slice.byteLength;
        controller.enqueue(encoder.encode(Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString("base64")));
        return;
      }
      if (!finished) { finished = true; controller.enqueue(encoder.encode(part.after + tail)); return; }
      controller.close();
    },
  });
}

export type IsdsClient = {
  readonly environment: IsdsEnvironment;
  ownerInfo(): Promise<ops.OwnerInfo>;
  listMessages(input: ops.ListMessagesInput): Promise<ops.MessagePage>;
  downloadSignedMessage(id: MessageId, direction: ops.Direction): Promise<Uint8Array>;
  downloadSignedDeliveryInfo(id: MessageId): Promise<Uint8Array>;
  markDownloaded(id: MessageId): Promise<void>;
  findDataBox(input: ops.FindDataBoxInput): Promise<ops.DataBoxInfo[]>;
  searchDataBoxes(input: ops.SearchDataBoxInput): Promise<ops.SearchDataBoxResult>;
  /** Sends an ordinary message, or a large-volume one (VoDZ) when the attachments exceed 20 MB. */
  createMessage(input: ops.CreateMessageInput, hooks?: ops.CreateMessageHooks): Promise<MessageId>;
};

export function createIsdsClient(options: IsdsClientOptions): IsdsClient {
  const { environment, username, password } = options;
  if (username === "" || password === "") {
    return fail({ kind: "invalid_input", message: "Username and password are required" });
  }
  const transport = options.transport ?? fetchTransport;
  // A signed large-volume message is up to about 140 MB of SOAP; only its operations may read that much.
  const largeTransport = options.transport ?? createFetchTransport(MAX_BIG_RESPONSE_BYTES);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const largeTimeoutMs = options.largeTimeoutMs ?? DEFAULT_LARGE_TIMEOUT_MS;
  const authorization = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;

  const call: ops.Call = async (operation: OperationName, inner: string | ops.StreamedBody) => {
    const large = isVodzOperation(operation);
    const { head, tail } = envelopeParts(operation, large);
    const response = await (large ? largeTransport : transport)({
      url: operationUrl(environment, operation),
      body: typeof inner === "string" ? head + inner + tail : streamedBody(head, inner, tail),
      // The VoDZ service speaks SOAP 1.2, whose media type replaces the SOAPAction header.
      headers: large
        ? { "Content-Type": "application/soap+xml; charset=utf-8", Authorization: authorization }
        : { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""', Authorization: authorization },
      signal: AbortSignal.timeout(large ? largeTimeoutMs : timeoutMs),
    }).catch((error: unknown) => {
      if (error instanceof IsdsFailure) throw error;
      const message = error instanceof Error ? error.name : "unknown error";
      return fail({ kind: "network", message });
    });
    return parseResponse(operation, response.status, response.body);
  };

  return Object.freeze({
    environment,
    ownerInfo: () => ops.ownerInfo(call),
    listMessages: (input) => ops.listMessages(call, input),
    downloadSignedMessage: (id, direction) => ops.downloadSignedMessage(call, id, direction),
    downloadSignedDeliveryInfo: (id) => ops.downloadSignedDeliveryInfo(call, id),
    markDownloaded: (id) => ops.markDownloaded(call, id),
    findDataBox: (input) => ops.findDataBox(call, input),
    searchDataBoxes: (input) => ops.searchDataBoxes(call, input),
    createMessage: (input, hooks) => ops.createMessage(call, input, hooks),
  });
}
