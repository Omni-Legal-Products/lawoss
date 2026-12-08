import { ApiError } from "../../errors.js";
import { IsdsFailure, type IsdsFailureDetail } from "./isds-runtime.js";

type Mapping = { status: number; code: string; message: string };

/**
 * The only place an ISDS failure becomes an API error. 401 is never used: the app reads it as its own
 * session being refused. Texts are fixed; no request, header or credential reaches them.
 */
const ISDS_FAILURES: { readonly [Kind in IsdsFailureDetail["kind"]]: Mapping } = {
  auth: { status: 422, code: "data_box_auth", message: "The data box refused the user name or password." },
  password_expired: { status: 422, code: "data_box_password_expired", message: "The data box password has expired. Change it in the data box portal and save the new one here." },
  not_found: { status: 404, code: "data_box_not_found", message: "The data box or message was not found." },
  postal_messages_refused: {
    status: 422, code: "data_box_postal_messages_refused",
    message: "This data box does not accept postal data messages (PDZ) from other data boxes, and ISDS does not let it be looked up. Contact the recipient another way.",
  },
  not_delivered_yet: {
    status: 409, code: "data_box_not_delivered_yet",
    message: "ISDS has not delivered this message into the recipient's box yet, so its signed copy is not available. Try again in a few minutes.",
  },
  http: { status: 502, code: "data_box_http", message: "The data box service answered with an HTTP error." },
  isds: { status: 502, code: "data_box_isds", message: "The data box service refused the request." },
  soap_fault: { status: 502, code: "data_box_isds", message: "The data box service returned a SOAP fault while processing the request." },
  network: { status: 503, code: "data_box_network", message: "The data box service could not be reached in time." },
  malformed_response: { status: 502, code: "data_box_malformed_response", message: "The data box service sent an answer that could not be read." },
  too_large: { status: 413, code: "data_box_too_large", message: "The message is larger than this app accepts. Large-volume messages are not supported." },
  invalid_input: { status: 400, code: "data_box_invalid_input", message: "The request to the data box is not valid." },
  not_cms: { status: 502, code: "data_box_not_zfo", message: "The downloaded message is not a signed ZFO file." },
  invalid_zfo: { status: 502, code: "data_box_invalid_zfo", message: "The downloaded ZFO file could not be read." },
};

function supplement(detail: IsdsFailureDetail): string {
  if (detail.kind === "isds" || detail.kind === "soap_fault") return ` (${detail.code}: ${detail.message})`;
  if (detail.kind === "invalid_input") return ` ${detail.message}`;
  if (detail.kind === "http") return ` (${detail.status})`;
  return "";
}

export function isdsApiError(detail: IsdsFailureDetail, details: Record<string, unknown> = {}): ApiError {
  const mapping = ISDS_FAILURES[detail.kind];
  return new ApiError(mapping.status, mapping.code, `${mapping.message}${supplement(detail)}`, { kind: detail.kind, ...details });
}

/** For `catch`: an ISDS failure becomes its API error, anything else passes through unchanged. */
export function asApiError(error: unknown): unknown {
  return error instanceof IsdsFailure ? isdsApiError(error.detail) : error;
}
