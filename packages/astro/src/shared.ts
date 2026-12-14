import type { AxioloErrorCode, Fit, OutputFormat } from '@axiolo/image';

/**
 * Service settings Astro stores in `image.service.config`. Astro can write this object
 * into build output, so it never holds the API key.
 */
export interface AxioloServiceConfig {
  /** API origin. Defaults to AXIOLO_BASE_URL, then https://compressor.axiolo.com. */
  baseUrl?: string | undefined;
  /** Most API requests in flight at once. Defaults to 4. */
  concurrency?: number | undefined;
  /** Retries after network errors and 5xx answers. Defaults to 3. */
  retries?: number | undefined;
  /** What to do when the API fails: use Sharp (default) or fail the build. */
  fallback?: 'sharp' | 'error' | undefined;
  /** Use the API during `astro dev` too. Defaults to false, so dev uses Sharp. */
  dev?: boolean | undefined;
  /** The Astro command, set by the integration. */
  command?: 'dev' | 'build' | 'preview' | 'sync' | undefined;
}

/** State shared by the integration and the image service in one process. */
export interface SharedState {
  apiKey: string | undefined;
  /** Set after an error that would repeat for every image, like a monthly limit. */
  stickyFailure: AxioloErrorCode | undefined;
  /** Fallback reasons already logged in this build. */
  logged: Set<string>;
}

const STATE_KEY = Symbol.for('@axiolo/astro.state');

/**
 * The integration and the service can load as separate copies of this package (Astro
 * bundles the service), so their state lives on globalThis.
 */
export function sharedState(): SharedState {
  const store = globalThis as unknown as Record<symbol, SharedState | undefined>;
  let state = store[STATE_KEY];
  if (!state) {
    state = { apiKey: undefined, stickyFailure: undefined, logged: new Set() };
    store[STATE_KEY] = state;
  }
  return state;
}

/** Forget sticky failures and logged reasons. Called when a build starts. */
export function resetBuildState(): void {
  const state = sharedState();
  state.stickyFailure = undefined;
  state.logged.clear();
}

/** Astro's quality presets, the same numbers its Sharp service uses. */
export const QUALITY_PRESETS: Readonly<Record<string, number>> = {
  low: 25,
  mid: 50,
  high: 80,
  max: 100,
};

/** Map Astro's quality (a preset, a number or a numeric string) to 0 to 100. */
export function mapQuality(quality: unknown): number {
  let value: number | undefined;
  if (typeof quality === 'number') value = quality;
  else if (typeof quality === 'string') {
    const preset = QUALITY_PRESETS[quality.trim().toLowerCase()];
    if (preset !== undefined) return preset;
    if (quality.trim() !== '') value = Number(quality);
  }
  if (value === undefined || !Number.isFinite(value)) return 80;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** Astro's CSS object-fit values mapped to the API's Sharp-style fits, as Astro's Sharp service does. */
const FIT_MAP: Readonly<Record<string, Fit>> = {
  fill: 'fill',
  contain: 'inside',
  cover: 'cover',
  none: 'outside',
  'scale-down': 'inside',
  outside: 'outside',
  inside: 'inside',
};

/**
 * Resize options for the API.
 *
 * Fit and position only apply when both width and height are set. Like Astro 6 and
 * later, a missing fit then means `cover`, so the image is cropped to the box.
 */
export function mapResize(transform: Readonly<Record<string, unknown>>): {
  width?: number;
  height?: number;
  fit?: Fit;
  position?: string;
} {
  const width =
    typeof transform.width === 'number' && transform.width > 0
      ? Math.round(transform.width)
      : undefined;
  const height =
    typeof transform.height === 'number' && transform.height > 0
      ? Math.round(transform.height)
      : undefined;
  const resize: { width?: number; height?: number; fit?: Fit; position?: string } = {};
  if (width !== undefined) resize.width = width;
  if (height !== undefined) resize.height = height;
  if (width !== undefined && height !== undefined) {
    resize.fit =
      typeof transform.fit === 'string' && transform.fit !== ''
        ? (FIT_MAP[transform.fit] ?? 'inside')
        : 'cover';
    if (typeof transform.position === 'string' && transform.position.trim() !== '') {
      resize.position = transform.position.trim();
    }
  }
  return resize;
}

const API_FORMATS: ReadonlySet<string> = new Set<OutputFormat>([
  'webp',
  'avif',
  'jpeg',
  'png',
  'jxl',
  'gif',
  'svg',
]);

/** The API format for an Astro output format, or undefined when the API has none. */
export function toApiFormat(format: unknown): OutputFormat | undefined {
  if (typeof format !== 'string') return undefined;
  const lower = format.toLowerCase();
  const normalized = lower === 'jpg' ? 'jpeg' : lower;
  return API_FORMATS.has(normalized) ? (normalized as OutputFormat) : undefined;
}
