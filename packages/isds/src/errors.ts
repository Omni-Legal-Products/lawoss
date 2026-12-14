export type IsdsError =
  | { kind: "auth" }
  | { kind: "password_expired"; message: string }
  | { kind: "not_found"; message: string }
  | { kind: "postal_messages_refused"; message: string }
  | { kind: "not_delivered_yet"; message: string }
  | { kind: "http"; status: number }
  | { kind: "isds"; code: string; message: string }
  | { kind: "soap_fault"; code: string; message: string }
  | { kind: "network"; message: string }
  | { kind: "malformed_response"; message: string }
  | { kind: "too_large"; limitBytes: number }
  | { kind: "invalid_input"; message: string };

export type ZfoError = { kind: "not_cms" } | { kind: "invalid_zfo"; message: string };

export type IsdsFailureDetail = IsdsError | ZfoError;

export class IsdsFailure extends Error {
  readonly detail: IsdsFailureDetail;

  constructor(detail: IsdsFailureDetail) {
    super(describeFailure(detail));
    this.name = "IsdsFailure";
    this.detail = detail;
  }
}

export function describeFailure(detail: IsdsFailureDetail): string {
  switch (detail.kind) {
    case "auth":
      return "ISDS authentication failed";
    case "http":
      return `ISDS HTTP error ${detail.status}`;
    case "isds":
      return `ISDS error ${detail.code}: ${detail.message}`;
    case "soap_fault":
      return `SOAP fault ${detail.code}: ${detail.message}`;
    case "too_large":
      return `ISDS response exceeds ${detail.limitBytes} bytes`;
    case "not_cms":
      return "Input is not a CMS SignedData (ZFO) document";
    case "password_expired":
    case "not_found":
    case "postal_messages_refused":
    case "not_delivered_yet":
    case "network":
    case "malformed_response":
    case "invalid_input":
    case "invalid_zfo":
      return `${detail.kind}: ${detail.message}`;
  }
}

export function fail(detail: IsdsFailureDetail): never {
  throw new IsdsFailure(detail);
}

// ISDS signals auth problems through HTTP 401 and, on some services, status 0001.
// An expired password (90-day rotation) arrives as an authentication failure whose message says so.
export function classifyStatus(code: string, message: string): IsdsError {
  const lower = message.toLowerCase();
  if (code === "0001" || lower.includes("authentication") || lower.includes("autentizac")) {
    if (lower.includes("expired") || lower.includes("platnost") || lower.includes("vypr")) {
      return { kind: "password_expired", message };
    }
    return { kind: "auth" };
  }
  // Seen live on 2026-12-07: FindDataBox for a natural person's box that does not accept postal data messages (PDZ).
  if (code === "0009" && /po[šs]tovn/i.test(message)) return { kind: "postal_messages_refused", message };
  // Seen live on 2026-12-08: SignedSentMessageDownload right after CreateMessage, before ISDS delivered the message into the recipient's box.
  if (code === "1229") return { kind: "not_delivered_yet", message };
  if (code === "1211" || lower.includes("not found") || lower.includes("nenalezen") || lower.includes("neexistuje")) {
    return { kind: "not_found", message };
  }
  return { kind: "isds", code, message };
}
