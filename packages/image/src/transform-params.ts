import { DEFAULT_BASE_URL, normalizeBaseUrl } from './constants.js';
import type { Fit, OutputFormat } from './types.js';

/** Options for an image transform URL. */
export interface ImageUrlOptions {
  /** Public image key from https://compressor.axiolo.com/settings. Not a secret. */
  key: string;
  /** Absolute http(s) URL of the original image. */
  src: string;
  /** Target width in pixels. */
  width?: number | undefined;
  /** Target height in pixels. Needs a signed URL. */
  height?: number | undefined;
  /** Quality from 1 to 100. The server uses 75 when it's not set. */
  quality?: number | undefined;
  /** Output format. The server default, `auto`, follows the browser's Accept header. */
  format?: OutputFormat | undefined;
  /** How to fit both width and height. Needs a signed URL. */
  fit?: Fit | undefined;
  /** CSS object-position for `cover` crops. Needs a signed URL. */
  position?: string | undefined;
  /** API origin. Defaults to https://compressor.axiolo.com. */
  baseUrl?: string | undefined;
}

/** Query parameters in signing order: url, w, h, q, f, fit, pos. Values are raw. */
export type TransformParams = Array<[string, string]>;

/** The largest width or height the server accepts in a URL. */
export const MAX_URL_DIMENSION = 8192;
/** The longest source URL the server accepts. */
export const MAX_SOURCE_URL_LENGTH = 2048;

function dimension(name: string, value: number): string {
  if (!Number.isInteger(value) || value < 1 || value > MAX_URL_DIMENSION) {
    throw new TypeError(
      `${name} must be an integer from 1 to ${MAX_URL_DIMENSION}, got ${String(value)}`
    );
  }
  return String(value);
}

/**
 * Check the options and list the query parameters that are set, in signing order.
 *
 * @throws TypeError when the key is empty, src isn't an absolute http(s) URL of at most
 *   2048 characters, or a number is out of range.
 */
export function transformParams(options: ImageUrlOptions): TransformParams {
  if (typeof options.key !== 'string' || options.key.trim() === '') {
    throw new TypeError('key must be a non-empty string');
  }
  let source: URL;
  try {
    source = new URL(options.src);
  } catch {
    throw new TypeError(`src must be an absolute URL, got "${options.src}"`);
  }
  if (source.protocol !== 'http:' && source.protocol !== 'https:') {
    throw new TypeError(`src must be an http or https URL, got "${options.src}"`);
  }
  if (options.src.length > MAX_SOURCE_URL_LENGTH) {
    throw new TypeError(`src must be at most ${MAX_SOURCE_URL_LENGTH} characters long`);
  }

  const params: TransformParams = [['url', options.src]];
  if (options.width !== undefined)
    params.push(['w', dimension('width', options.width)]);
  if (options.height !== undefined)
    params.push(['h', dimension('height', options.height)]);
  if (options.quality !== undefined) {
    if (
      !Number.isInteger(options.quality) ||
      options.quality < 1 ||
      options.quality > 100
    ) {
      throw new TypeError(
        `quality must be an integer from 1 to 100, got ${String(options.quality)}`
      );
    }
    params.push(['q', String(options.quality)]);
  }
  if (options.format !== undefined) params.push(['f', options.format]);
  if (options.fit !== undefined) params.push(['fit', options.fit]);
  if (options.position !== undefined && options.position.trim() !== '') {
    params.push(['pos', options.position]);
  }
  return params;
}

/** Build GET {baseUrl}/api/img/{key}?<params>[&s=<signature>]. */
export function buildTransformUrl(
  options: Pick<ImageUrlOptions, 'key' | 'baseUrl'>,
  params: TransformParams,
  signature?: string
): string {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
  const search = new URLSearchParams(params);
  if (signature !== undefined) search.append('s', signature);
  return `${baseUrl}/api/img/${encodeURIComponent(options.key)}?${search.toString()}`;
}
