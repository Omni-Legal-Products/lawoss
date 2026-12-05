declare const dataBoxIdBrand: unique symbol;
declare const messageIdBrand: unique symbol;

export type DataBoxId = string & { readonly [dataBoxIdBrand]: true };
export type MessageId = string & { readonly [messageIdBrand]: true };

const DATA_BOX_ID = /^[a-z0-9]{7}$/;
const MESSAGE_ID = /^[0-9]{1,20}$/;

export function isDataBoxId(value: string): value is DataBoxId {
  return DATA_BOX_ID.test(value);
}

export function isMessageId(value: string): value is MessageId {
  return MESSAGE_ID.test(value);
}

export function parseDataBoxId(value: string): DataBoxId | null {
  const trimmed = value.trim();
  return isDataBoxId(trimmed) ? trimmed : null;
}

export function parseMessageId(value: string | number): MessageId | null {
  const text = typeof value === "number" ? (Number.isSafeInteger(value) && value >= 0 ? String(value) : "") : value.trim();
  return isMessageId(text) ? text : null;
}
