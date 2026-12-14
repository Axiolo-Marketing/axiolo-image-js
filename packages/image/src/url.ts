/**
 * Image transform URLs. Safe in browsers: this module has no Node.js imports.
 *
 * @module
 */
import { buildTransformUrl, transformParams } from './transform-params.js';
import type { ImageUrlOptions } from './transform-params.js';

export type { ImageUrlOptions } from './transform-params.js';
export type { Fit, OutputFormat } from './types.js';
export { DEFAULT_BASE_URL } from './constants.js';

/**
 * Build an unsigned transform URL:
 * `{baseUrl}/api/img/{key}?url=...&w=...&q=...&f=...`
 *
 * The server optimizes the image on the first request and serves it from cache after
 * that. Unsigned URLs may only use `src`, `width`, `quality` and `format`. The server
 * rounds `width` up to the next Next.js image size and `quality` to the nearest
 * multiple of 5. Use signedImageUrl from `@axiolo/image/sign` for `height`, `fit` and
 * `position`.
 *
 * @throws TypeError when the key is empty, src isn't an absolute http(s) URL, or a
 *   number is out of range.
 */
export function imageUrl(options: ImageUrlOptions): string {
  return buildTransformUrl(options, transformParams(options));
}
