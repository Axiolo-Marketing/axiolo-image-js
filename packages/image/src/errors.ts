/**
 * Why a request to the Axiolo API failed.
 *
 * - `not_smaller`: the image or PDF is already as small as it gets. No credits were charged.
 * - `compression_failed`: the server couldn't process the file.
 * - `insufficient_credits`: the account needs more credits (HTTP 402).
 * - `monthly_limit_exceeded`: the account reached its monthly compression limit (HTTP 429).
 * - `rate_limited`: the per-minute limit kept answering 429 after five waits.
 * - `unauthorized`: the API key was missing on the server side, wrong or revoked (HTTP 401 or 403).
 * - `invalid_request`: the server rejected the request or the file (HTTP 400, 413 or 415).
 * - `missing_api_key`: no API key was configured, so no request was sent.
 * - `timeout`: a queued compression didn't finish in time.
 * - `network`: the server couldn't be reached, even after retries.
 * - `server`: the server kept answering with a 5xx status, even after retries.
 */
export type AxioloErrorCode =
  | 'not_smaller'
  | 'compression_failed'
  | 'insufficient_credits'
  | 'monthly_limit_exceeded'
  | 'rate_limited'
  | 'unauthorized'
  | 'invalid_request'
  | 'missing_api_key'
  | 'timeout'
  | 'network'
  | 'server';

/** Extra facts an AxioloError can carry. */
export interface AxioloErrorDetails {
  /** HTTP status of the response that caused the error, when there was one. */
  status?: number | undefined;
  /** Credits the request needed (insufficient_credits only). */
  creditsRequired?: number | undefined;
  /** Credits left on the account (insufficient_credits only). */
  creditsAvailable?: number | undefined;
  /** Seconds the server asked to wait (rate_limited only). */
  retryAfter?: number | undefined;
  /** Server task ID, when the error came from a queued compression. */
  taskId?: string | undefined;
  /** The underlying error, such as a network failure. */
  cause?: unknown;
}

/** Error thrown by every Axiolo client call. Check `code` to decide what to do. */
export class AxioloError extends Error {
  override readonly name = 'AxioloError';
  readonly code: AxioloErrorCode;
  readonly status: number | undefined;
  readonly creditsRequired: number | undefined;
  readonly creditsAvailable: number | undefined;
  readonly retryAfter: number | undefined;
  readonly taskId: string | undefined;

  constructor(
    code: AxioloErrorCode,
    message: string,
    details: AxioloErrorDetails = {}
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.code = code;
    this.status = details.status;
    this.creditsRequired = details.creditsRequired;
    this.creditsAvailable = details.creditsAvailable;
    this.retryAfter = details.retryAfter;
    this.taskId = details.taskId;
  }
}

/** True when the value is an AxioloError, even one from another copy of this package. */
export function isAxioloError(value: unknown): value is AxioloError {
  return (
    value instanceof AxioloError ||
    (value instanceof Error &&
      value.name === 'AxioloError' &&
      typeof (value as { code?: unknown }).code === 'string')
  );
}
