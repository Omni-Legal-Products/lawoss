import type { MessageEnvelope, ParsedZfo } from "./isds-runtime.js";

/** The kept message is a snapshot from its download; the receipt knows whether it has been accepted since. */
export function withReceipt(envelope: MessageEnvelope, receipt: ParsedZfo | null): MessageEnvelope {
  if (!receipt || receipt.envelope.acceptanceTime === null || envelope.acceptanceTime !== null) return envelope;
  const { acceptanceTime, status, statusText } = receipt.envelope;
  return { ...envelope, acceptanceTime, ...(status === null ? {} : { status, statusText }) };
}
