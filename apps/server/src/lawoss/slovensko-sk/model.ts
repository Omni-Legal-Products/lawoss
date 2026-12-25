import { createHash } from 'node:crypto';
import { SlovenskoSkFailure } from './errors.js';

export type EdeskFolder = { readonly id: number; readonly parentId: number | null; readonly name: string; readonly system: boolean };

export type EdeskHeader = {
  readonly id: number;
  readonly messageClass: string;
  readonly messageId: string;
  readonly correlationId: string;
  readonly subject: string;
  readonly deliveredAt: string;
};

export type EdeskObject = {
  readonly id: string;
  readonly name: string | null;
  readonly objectClass: 'FORM' | 'ATTACHMENT';
  readonly signed: boolean | null;
  readonly mimeType: string;
  readonly encoding: 'Base64' | 'XML';
  readonly content: string;
};

export type EdeskDeliveryNotification = {
  readonly deliveryPeriodEndAt: string | null;
  readonly consignmentMessageId: string | null;
  readonly consignmentSubject: string | null;
};

export type EdeskMessage = EdeskHeader & {
  readonly senderUri: string | null;
  readonly recipientUri: string | null;
  readonly type: string | null;
  readonly objects: readonly EdeskObject[];
  readonly deliveryNotification: EdeskDeliveryNotification | null;
  /** The SKTalk message exactly as UPVS delivered it; the authoritative original. */
  readonly originalXml: string;
  readonly parseError: boolean;
};

type Json = Record<string, unknown>;
const invalid = (): never => { throw new SlovenskoSkFailure('invalid_response'); };
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const record = (value: unknown): Json => (isRecord(value) ? value : invalid());
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : invalid());
const text = (value: unknown): string => (typeof value === 'string' ? value : invalid());
const optionalText = (value: unknown): string | null => (value === null || value === undefined ? null : text(value));
const positiveInt = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : invalid());
const bool = (value: unknown): boolean => (typeof value === 'boolean' ? value : invalid());
const time = (value: unknown): string => (Number.isNaN(Date.parse(text(value))) ? invalid() : text(value));
const optionalTime = (value: unknown): string | null => (value === null || value === undefined ? null : time(value));

export const parseFolders = (body: unknown): EdeskFolder[] => array(body).map(item => {
  const folder = record(item);
  return {
    id: positiveInt(folder.id),
    parentId: folder.parent_id === null || folder.parent_id === undefined ? null : positiveInt(folder.parent_id),
    name: text(folder.name),
    system: bool(folder.system),
  };
});

const parseHeader = (value: unknown): EdeskHeader => {
  const header = record(value);
  return {
    id: positiveInt(header.id),
    messageClass: text(header.class),
    messageId: text(header.message_id),
    correlationId: text(header.correlation_id),
    subject: text(header.subject),
    deliveredAt: time(header.delivered_at),
  };
};

export const parseHeaders = (body: unknown): EdeskHeader[] => array(body).map(parseHeader);

const parseObject = (value: unknown): EdeskObject => {
  const object = record(value);
  const objectClass = object.class === 'FORM' || object.class === 'ATTACHMENT' ? object.class : invalid();
  const encoding = object.encoding === 'Base64' || object.encoding === 'XML' ? object.encoding : invalid();
  return {
    id: text(object.id),
    name: optionalText(object.name),
    objectClass,
    signed: object.signed === null || object.signed === undefined ? null : bool(object.signed),
    mimeType: text(object.mime_type),
    encoding,
    content: text(object.content),
  };
};

const parseDeliveryNotification = (value: unknown): EdeskDeliveryNotification | null => {
  if (value === null || value === undefined) return null;
  const notification = record(value);
  const consignment = notification.consignment === null || notification.consignment === undefined ? null : record(notification.consignment);
  return {
    deliveryPeriodEndAt: optionalTime(notification.delivery_period_end_at),
    consignmentMessageId: consignment ? optionalText(consignment.message_id) : null,
    consignmentSubject: consignment ? optionalText(consignment.message_subject) : null,
  };
};

export const parseMessage = (body: unknown): EdeskMessage => {
  const message = record(body);
  return {
    ...parseHeader(message),
    senderUri: optionalText(message.sender_uri),
    recipientUri: optionalText(message.recipient_uri),
    type: optionalText(message.type),
    objects: array(message.objects).map(parseObject),
    deliveryNotification: parseDeliveryNotification(message.delivery_notification),
    originalXml: text(message.original_xml),
    parseError: bool(message.parse_error),
  };
};

export type DecodedObject = { readonly bytes: Buffer; readonly sha256: string };

const BASE64 = /^[A-Za-z0-9+/\r\n]*={0,2}\s*$/;

/** Decodes an object's content to the exact bytes the gateway delivered. Malformed Base64 is refused, never repaired. */
export const decodeObject = (object: EdeskObject): DecodedObject => {
  if (object.encoding === 'Base64' && !BASE64.test(object.content)) throw new SlovenskoSkFailure('invalid_response');
  const bytes = object.encoding === 'Base64' ? Buffer.from(object.content, 'base64') : Buffer.from(object.content, 'utf8');
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
};

const EXTENSIONS: Readonly<Record<string, string>> = {
  'application/pdf': '.pdf',
  'application/x-eform-xml': '.xml',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'application/vnd.etsi.asic-e+zip': '.asice',
  'application/vnd.etsi.asic-s+zip': '.asics',
  'application/pkcs7-mime': '.p7m',
  'application/x-zep': '.zep',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/msword': '.doc',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/tiff': '.tif',
  'text/plain': '.txt',
};

/** A safe single-segment file name for an object; the extension follows the declared MIME type when the name has none. */
export const objectFileName = (object: EdeskObject, index: number): string => {
  const base = (object.name ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 120)
    .trim() || `priloha ${index + 1}`;
  const safeBase = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(base) ? `_${base}` : base;
  const extension = EXTENSIONS[object.mimeType.toLowerCase().split(';')[0]?.trim() ?? ''] ?? '';
  return extension && !safeBase.toLowerCase().endsWith(extension) ? `${safeBase}${extension}` : safeBase;
};
