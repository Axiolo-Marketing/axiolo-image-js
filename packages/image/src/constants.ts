/** The hosted API. */
export const DEFAULT_BASE_URL = 'https://compressor.axiolo.com';

/** Where people create API keys and image keys. */
export const SETTINGS_URL = 'https://compressor.axiolo.com/settings';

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
