import type { VariantOutputFormat } from './types.js';

/** The hosted API. */
export const DEFAULT_BASE_URL = 'https://compressor.axiolo.com';

/** Where people create API keys and image keys. */
export const SETTINGS_URL = 'https://compressor.axiolo.com/settings';

/**
 * How many compressions one set of copies counts as with `client.compressVariants`: one
 * image in one format, at up to MAX_WIDTHS_PER_SET widths. The API keeps the same table.
 * It follows the CPU time each format takes, measured against one compression.
 */
export const COPY_SET_UNITS: Readonly<Record<VariantOutputFormat, number>> = {
  avif: 2,
  jxl: 5,
  webp: 1,
  jpeg: 1,
  png: 2,
};

/** Widths the API takes in one set. The client splits longer lists into several sets. */
export const MAX_WIDTHS_PER_SET = 6;

/**
 * Check that a base URL is an absolute http(s) URL and drop trailing slashes.
 *
 * @throws TypeError when the value isn't an http or https URL.
 */
export function normalizeBaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`baseUrl must be an absolute URL, got "${value}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError(`baseUrl must use http or https, got "${value}"`);
  }
  return value.trim().replace(/\/+$/, '');
}
