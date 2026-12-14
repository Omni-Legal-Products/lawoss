/** Closed failure codes of the slovensko.sk API client. Messages never carry response bodies or secrets. */
export type SlovenskoSkFailureCode =
  | 'invalid_config'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'gateway_unavailable'
  | 'timeout'
  | 'network'
  | 'cancelled'
  | 'body_too_large'
  | 'invalid_response';

export class SlovenskoSkFailure extends Error {
  readonly code: SlovenskoSkFailureCode;
  readonly status: number | null;

  constructor(code: SlovenskoSkFailureCode, status: number | null = null) {
    super(status === null ? `slovensko.sk: ${code}` : `slovensko.sk: ${code} (HTTP ${status})`);
    this.name = 'SlovenskoSkFailure';
    this.code = code;
    this.status = status;
  }
}

export const failureForStatus = (status: number): SlovenskoSkFailure => {
  if (status === 401) return new SlovenskoSkFailure('unauthorized', status);
  if (status === 403) return new SlovenskoSkFailure('forbidden', status);
  if (status === 404) return new SlovenskoSkFailure('not_found', status);
  if (status === 429) return new SlovenskoSkFailure('rate_limited', status);
  if (status === 408 || status >= 500) return new SlovenskoSkFailure('gateway_unavailable', status);
  return new SlovenskoSkFailure('invalid_response', status);
};
