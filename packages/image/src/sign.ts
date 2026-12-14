/**
 * Signed image transform URLs. Node.js only: the signing secret must stay on the server.
 *
 * @module
 */
import { createHmac } from 'node:crypto';

import { buildTransformUrl, transformParams } from './transform-params.js';
import type { ImageUrlOptions, TransformParams } from './transform-params.js';

export type { ImageUrlOptions } from './transform-params.js';

/** Options for signedImageUrl: the transform options plus the key's signing secret. */
export interface SignedImageUrlOptions extends ImageUrlOptions {
  /** Signing secret for the image key. Keep it out of browser code. */
  signingSecret: string;
}

/**
 * Sign transform parameters the way the server checks them.
 *
 * The canonical string is the key, then one `name=value` line per parameter that is
 * set (url, w, h, q, f, fit, pos), joined with newlines. Values are unencoded. The
 * signature is the first 16 bytes of HMAC-SHA256(secret, canonical) in base64url
 * without padding.
 */
function signParams(
  key: string,
  params: TransformParams,
  signingSecret: string
): string {
  const canonical = [key, ...params.map(([name, value]) => `${name}=${value}`)].join(
    '\n'
  );
  return createHmac('sha256', Buffer.from(signingSecret, 'utf8'))
    .update(Buffer.from(canonical, 'utf8'))
    .digest()
    .subarray(0, 16)
    .toString('base64url');
}

/**
 * Build a signed transform URL. Signed URLs can also set `height`, `fit` and
 * `position`, and they work with keys that only accept signed requests.
 *
 * @throws TypeError when the signing secret is empty or the options are invalid.
 */
export function signedImageUrl(options: SignedImageUrlOptions): string {
  if (typeof options.signingSecret !== 'string' || options.signingSecret === '') {
    throw new TypeError('signingSecret must be a non-empty string');
  }
  const params = transformParams(options);
  return buildTransformUrl(
    options,
    params,
    signParams(options.key, params, options.signingSecret)
  );
}
