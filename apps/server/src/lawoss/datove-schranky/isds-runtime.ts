// Bun bundles this module together with the ISDS client and its ASN.1 parser (see the server build script),
// so the packaged server never resolves a workspace package at run time. Import ISDS only through this file.
export {
  IsdsFailure, MAX_MESSAGE_BYTES, attachmentFormat, createIsdsClient, hasUnsafeText, parseDataBoxId, parseMessageId, parseZfo, safeAttachmentName,
  stripUnsafeText,
} from "@legalwork/isds";
export type {
  CreateMessageInput, DataBoxId, DataBoxInfo, DeliveryEvent, Direction, IsdsClient, IsdsClientOptions, IsdsEnvironment, IsdsFailureDetail,
  MessageEnvelope, MessageId, OutgoingFile, ParsedZfo,
} from "@legalwork/isds";
