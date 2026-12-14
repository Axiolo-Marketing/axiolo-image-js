/**
 * Astro image service that compresses with the Axiolo API and falls back to Sharp.
 *
 * Set it up with the `axiolo()` integration from `@axiolo/astro`, which adds this
 * entrypoint to `image.service` for you.
 *
 * @module
 */
import {
  createClient,
  detectFormat,
  isAnimated,
  isAxioloError,
  registerOutput,
  SETTINGS_URL,
} from '@axiolo/image';
import type { AxioloClient, OutputFormat } from '@axiolo/image';
import type { ImageOutputFormat, LocalImageService } from 'astro';
import { baseService } from 'astro/assets';

import { mapQuality, mapResize, sharedState, toApiFormat } from './shared.js';
import type { AxioloServiceConfig } from './shared.js';

export type { AxioloServiceConfig } from './shared.js';

type TransformLogger = Parameters<LocalImageService['transform']>[3];
type ImageConfigArgument = Parameters<
  LocalImageService<AxioloServiceConfig>['transform']
>[2];
type TransformOptions = Parameters<LocalImageService['transform']>[1];
type TransformResult = { data: Uint8Array; format: ImageOutputFormat };

/** Errors that would repeat for every image, so the rest of the build skips the API. */
const STICKY_CODES: ReadonlySet<string> = new Set([
  'missing_api_key',
  'unauthorized',
  'insufficient_credits',
  'monthly_limit_exceeded',
  'rate_limited',
  'network',
  'server',
  'timeout',
]);

const consoleLogger: TransformLogger = {
  info: (message: string) => console.info(message),
  warn: (message: string) => console.warn(message),
  error: (message: string) => console.error(message),
  debug: () => {},
} as unknown as TransformLogger;

const clients = new Map<string, AxioloClient>();

function clientFor(config: AxioloServiceConfig, apiKey: string): AxioloClient {
  const id = JSON.stringify([
    apiKey,
    config.baseUrl,
    config.concurrency,
    config.retries,
  ]);
  let client = clients.get(id);
  if (!client) {
    client = createClient({
      apiKey,
      baseUrl: config.baseUrl,
      concurrency: config.concurrency,
      retries: config.retries,
    });
    clients.set(id, client);
  }
  return client;
}

function isDev(config: AxioloServiceConfig): boolean {
  if (config.command) return config.command === 'dev';
  return process.env.NODE_ENV === 'development';
}

function reasonMessage(
  reason: string,
  config: AxioloServiceConfig,
  detail?: string
): string {
  const api = config.baseUrl ?? process.env.AXIOLO_BASE_URL ?? 'the Axiolo API';
  switch (reason) {
    case 'dev':
      return 'Using Sharp during astro dev, so local work spends no credits. Set dev: true in the axiolo() options to use the API.';
    case 'missing_api_key':
      return `No API key, so images use Sharp. Set AXIOLO_API_KEY. Create a key at ${SETTINGS_URL}.`;
    case 'unauthorized':
      return `The API key was rejected, so images use Sharp. Check it at ${SETTINGS_URL}.`;
    case 'insufficient_credits':
      return `The account is out of credits, so the remaining images use Sharp. Add credits at ${SETTINGS_URL}.`;
    case 'monthly_limit_exceeded':
      return 'The monthly compression limit was reached, so the remaining images use Sharp.';
    case 'rate_limited':
      return 'The API kept rate limiting requests, so the remaining images use Sharp.';
    case 'network':
      return `Couldn't reach ${api}, so the remaining images use Sharp.`;
    case 'server':
    case 'timeout':
      return `${api} kept failing, so the remaining images use Sharp.${detail ? ` Last error: ${detail}` : ''}`;
    case 'not_smaller':
      return 'Some images were already as small as the API could make them in the requested format, so Sharp encoded them.';
    case 'background':
      return 'The API has no background option, so images with a background use Sharp.';
    case 'animated':
      return 'The API converts only the first frame of an animation, so animated images use Sharp.';
    case 'format':
      return "Formats the API doesn't produce use Sharp.";
    default:
      return `The API couldn't process some images, so Sharp encoded them.${detail ? ` First error: ${detail}` : ''}`;
  }
}

const QUIET_REASONS: ReadonlySet<string> = new Set([
  'dev',
  'not_smaller',
  'background',
  'animated',
  'format',
]);

function logOnce(
  logger: TransformLogger,
  reason: string,
  config: AxioloServiceConfig,
  detail?: string
): void {
  const { logged } = sharedState();
  if (logged.has(reason)) return;
  logged.add(reason);
  // Astro's runtime logger has no label, so name the package in the message
  const message = `[@axiolo/astro] ${reasonMessage(reason, config, detail)}`;
  if (QUIET_REASONS.has(reason)) logger.info(message);
  else logger.warn(message);
}

async function sharpTransform(
  inputBuffer: Uint8Array,
  transform: TransformOptions,
  imageConfig: ImageConfigArgument,
  logger: TransformLogger
): Promise<TransformResult> {
  let sharpService: LocalImageService;
  try {
    sharpService = (await import('astro/assets/services/sharp'))
      .default as LocalImageService;
  } catch (error) {
    throw new Error(
      "@axiolo/astro needs Sharp to fall back on, but it couldn't be loaded. Install sharp, or fix the API error above.",
      { cause: error }
    );
  }
  const result = await sharpService.transform(
    inputBuffer,
    transform,
    imageConfig as unknown as Parameters<LocalImageService['transform']>[2],
    logger
  );
  // A passthrough (like SVG to SVG) returns the source itself: registering it would
  // make the build output pass skip every copy of that source
  if (!sameBytes(result.data, inputBuffer)) registerOutput(result.data);
  return result;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return Buffer.compare(a, b) === 0;
}

/** Why this image should skip the API, or undefined to use it. */
function skipReason(
  config: AxioloServiceConfig,
  transform: TransformOptions,
  inputBuffer: Uint8Array,
  requested: OutputFormat | undefined,
  inputFormat: string | undefined
): string | undefined {
  if (isDev(config) && config.dev !== true) return 'dev';
  if (!requested) return 'format';
  if (transform.background) return 'background';
  if (isAnimated(inputBuffer) && !(inputFormat === 'gif' && requested === 'gif')) {
    return 'animated';
  }
  return undefined;
}

const service: LocalImageService<AxioloServiceConfig> = {
  validateOptions: baseService.validateOptions,
  getURL: baseService.getURL,
  parseURL: baseService.parseURL,
  getHTMLAttributes: baseService.getHTMLAttributes,
  getSrcSet: baseService.getSrcSet,
  getRemoteSize: baseService.getRemoteSize,
  // background is hashed too: images that set it go through Sharp
  propertiesToHash: [
    'src',
    'width',
    'height',
    'format',
    'quality',
    'fit',
    'position',
    'background',
  ],

  async transform(inputBuffer, transform, imageConfig, logger) {
    const config: AxioloServiceConfig = imageConfig.service.config ?? {};
    const log = logger ?? consoleLogger;
    const inputFormat = detectFormat(inputBuffer);
    const requested =
      transform.format === undefined || transform.format === null
        ? inputFormat === 'svg'
          ? 'svg'
          : 'webp'
        : toApiFormat(transform.format);

    // SVG passthrough and SVG rasterizing follow Astro's own rules in its Sharp service
    if ((requested === 'svg') !== (inputFormat === 'svg')) {
      return sharpTransform(inputBuffer, transform, imageConfig, log);
    }

    const reason = skipReason(config, transform, inputBuffer, requested, inputFormat);
    if (reason) {
      logOnce(log, reason, config);
      return sharpTransform(inputBuffer, transform, imageConfig, log);
    }

    const state = sharedState();
    const fallbackOnly = config.fallback !== 'error';
    if (!state.apiKey && !process.env.AXIOLO_API_KEY) {
      if (!fallbackOnly) {
        throw new Error(
          `@axiolo/astro has no API key. Set AXIOLO_API_KEY. Create a key at ${SETTINGS_URL}.`
        );
      }
      logOnce(log, 'missing_api_key', config);
      return sharpTransform(inputBuffer, transform, imageConfig, log);
    }
    if (state.stickyFailure && fallbackOnly) {
      return sharpTransform(inputBuffer, transform, imageConfig, log);
    }

    const apiKey = state.apiKey ?? process.env.AXIOLO_API_KEY ?? '';
    try {
      const result = await clientFor(config, apiKey).compress(inputBuffer, {
        format: requested ?? 'webp',
        quality: mapQuality(transform.quality),
        lossless: false,
        filename: transform.src.split(/[?#]/)[0]?.split('/').pop() || undefined,
        ...(requested === 'svg' ? {} : mapResize(transform)),
      });
      registerOutput(result.data);
      return { data: result.data, format: result.format as ImageOutputFormat };
    } catch (error) {
      const code = isAxioloError(error) ? error.code : 'unknown';
      const message = error instanceof Error ? error.message : String(error);
      if (!fallbackOnly) {
        const failure = `@axiolo/astro couldn't compress ${transform.src}: ${message}`;
        throw new Error(failure, { cause: error });
      }
      if (isAxioloError(error) && STICKY_CODES.has(error.code)) {
        state.stickyFailure ??= error.code;
      }
      logOnce(log, code, config, message);
      return sharpTransform(inputBuffer, transform, imageConfig, log);
    }
  },
};

export default service;
