/**
 * Data box (ISDS) message envelope fields that the ISDS client (@legalwork/isds) reads and the app mailbox page shows.
 * One definition, so the client's parser and the app's JSON parser cannot drift apart.
 */

/** dmLegalTitle*: the legal basis of a message (law number and year, section, paragraph, point). */
export type DataBoxLegalTitle = { law: string | null; year: string | null; sect: string | null; par: string | null; point: string | null };

/** Envelope fields common to the ISDS client and the app. `Status` narrows dmMessageStatus where the client knows its codes. */
export type DataBoxEnvelopeFields<Status extends number = number> = {
  senderName: string | null;
  recipientName: string | null;
  annotation: string | null;
  senderRefNumber: string | null;
  recipientRefNumber: string | null;
  senderIdent: string | null;
  recipientIdent: string | null;
  deliveryTime: string | null;
  acceptanceTime: string | null;
  status: Status | null;
  statusText: string | null;
  /** A large-volume message (VoDZ), downloaded through the VoDZ service. */
  largeVolume: boolean;
  senderAddress: string | null;
  /** dmSenderType: 10 = public authority (OVM), 20 = legal person, 30 = self-employed person, 40 = natural person. */
  senderType: number | null;
  recipientAddress: string | null;
  toHands: string | null;
  personalDelivery: boolean | null;
  allowSubstDelivery: boolean | null;
  legalTitle: DataBoxLegalTitle | null;
  /** dmAttachmentSize: the attachments' size in kB as ISDS states it. */
  attachmentSizeKb: number | null;
  /** ISDS message subtype (dmType): I = initiating postal message whose reply the sender pays, O = such a reply, K = commercial; null = public. */
  messageType: string | null;
};
