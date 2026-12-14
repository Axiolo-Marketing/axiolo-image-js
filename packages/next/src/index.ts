/**
 * Next.js image loader for the Axiolo image compression API.
 *
 * Loaders run in the browser too, so this module only builds unsigned URLs and never
 * needs a secret.
 *
 * @module
 */
import { imageUrl } from '@axiolo/image/url';
import type { OutputFormat } from '@axiolo/image/url';

/** What Next.js passes to a loader. */
export interface ImageLoaderProps {
  src: string;
  width: number;
  quality?: number | undefined;
}

/** A Next.js image loader. */
export type ImageLoader = (props: ImageLoaderProps) => string;

/** Options for createLoader. */
export interface LoaderOptions {
  /** Public image key from https://compressor.axiolo.com/settings. Without it, src is returned as is. */
  key?: string | undefined;
  /** Your site's public origin, like https://example.com. Needed for relative src. */
  siteUrl?: string | undefined;
  /** API origin. Defaults to https://compressor.axiolo.com. */
  baseUrl?: string | undefined;
  /** Output format. Defaults to the server's `auto`, which follows the browser's Accept header. */
  format?: OutputFormat | undefined;
}

/**
 * Read one environment variable, or undefined where `process` doesn't exist.
 *
 * Each call site names its variable in full (`process.env.NEXT_PUBLIC_...`) so Next.js
 * can inline the value in browser bundles.
 */
function readEnv(read: () => string | undefined): string | undefined {
  try {
    const value = read();
    return value === undefined || value.trim() === '' ? undefined : value.trim();
  } catch {
    return undefined;
  }
}

function isAbsolute(src: string): boolean {
  return /^https?:\/\//i.test(src) || src.startsWith('//');
}

function absoluteSource(src: string, siteUrl: string | undefined): string {
  if (src.startsWith('//')) {
    const protocol = siteUrl ? new URL(siteUrl).protocol : 'https:';
    return `${protocol}${src}`;
  }
  return isAbsolute(src) ? src : new URL(src, siteUrl).href;
}

/**
 * Create a Next.js loader that points every image at the Axiolo transform URL.
 *
 * It returns src unchanged when there's no key, for data: and blob: URLs, and for
 * relative src when there's no siteUrl or NODE_ENV is development (the API can't
 * fetch localhost).
 */
export function createLoader(options: LoaderOptions = {}): ImageLoader {
  const key = options.key?.trim();
  const siteUrl = options.siteUrl?.trim() || undefined;
  return ({ src, width, quality }) => {
    if (!key) return src;
    if (src.startsWith('data:') || src.startsWith('blob:')) return src;
    if (!isAbsolute(src)) {
      if (!siteUrl) return src;
      if (readEnv(() => process.env.NODE_ENV) === 'development') return src;
    }
    try {
      return imageUrl({
        key,
        src: absoluteSource(src, siteUrl),
        width,
        quality,
        format: options.format,
        baseUrl: options.baseUrl?.trim() || undefined,
      });
    } catch {
      // A bad src or option shouldn't break the page: serve the original
      return src;
    }
  };
}

/**
 * Loader configured from NEXT_PUBLIC_AXIOLO_IMAGE_KEY, NEXT_PUBLIC_SITE_URL and
 * NEXT_PUBLIC_AXIOLO_BASE_URL.
 */
export default function axioloLoader(props: ImageLoaderProps): string {
  return createLoader({
    key: readEnv(() => process.env.NEXT_PUBLIC_AXIOLO_IMAGE_KEY),
    siteUrl: readEnv(() => process.env.NEXT_PUBLIC_SITE_URL),
    baseUrl: readEnv(() => process.env.NEXT_PUBLIC_AXIOLO_BASE_URL),
  })(props);
}
