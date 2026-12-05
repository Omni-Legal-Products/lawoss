import { type IsdsEnvironment, type OperationName, operationUrl } from "./endpoints.js";
import { IsdsFailure, fail } from "./errors.js";
import type { MessageId } from "./ids.js";
import * as ops from "./operations.js";
import { buildEnvelope, parseResponse } from "./soap.js";
import { DEFAULT_TIMEOUT_MS, type IsdsTransport, fetchTransport } from "./transport.js";

export type IsdsClientOptions = {
  environment: IsdsEnvironment;
  username: string;
  password: string;
  transport?: IsdsTransport;
  timeoutMs?: number;
};

export type IsdsClient = {
  readonly environment: IsdsEnvironment;
  ownerInfo(): Promise<ops.OwnerInfo>;
  listMessages(input: ops.ListMessagesInput): Promise<ops.MessagePage>;
  downloadSignedMessage(id: MessageId, direction: ops.Direction): Promise<Uint8Array>;
  downloadSignedDeliveryInfo(id: MessageId): Promise<Uint8Array>;
  markDownloaded(id: MessageId): Promise<void>;
  findDataBox(input: ops.FindDataBoxInput): Promise<ops.DataBoxInfo[]>;
  createMessage(input: ops.CreateMessageInput): Promise<MessageId>;
};

export function createIsdsClient(options: IsdsClientOptions): IsdsClient {
  const { environment, username, password } = options;
  if (username === "" || password === "") {
    return fail({ kind: "invalid_input", message: "Username and password are required" });
  }
  const transport = options.transport ?? fetchTransport;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const authorization = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;

  const call: ops.Call = async (operation: OperationName, innerXml: string) => {
    const response = await transport({
      url: operationUrl(environment, operation),
      body: buildEnvelope(operation, innerXml),
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""', Authorization: authorization },
      signal: AbortSignal.timeout(timeoutMs),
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
    createMessage: (input) => ops.createMessage(call, input),
  });
}
