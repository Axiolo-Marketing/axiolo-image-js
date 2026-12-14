/**
 * Astro integration for the Axiolo image compression API.
 *
 * @module
 */
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  clearRegisteredOutputs,
  createClient,
  FATAL_ERROR_CODES,
  findFiles,
  formatBytes,
  isRegisteredOutput,
  optimizeFiles,
  OutputManifest,
  savedPercent,
  SETTINGS_URL,
  summarizeResults,
} from '@axiolo/image';
import type { FileResult, PdfPreset } from '@axiolo/image';
import type { AstroIntegration, AstroIntegrationLogger } from 'astro';

import { resetBuildState, sharedState } from './shared.js';
import type { AxioloServiceConfig } from './shared.js';

export type { AxioloServiceConfig } from './shared.js';

/** Options for the axiolo() integration. Every field is optional. */
export interface AxioloOptions {
  /** API key. Defaults to AXIOLO_API_KEY from the environment or a .env file. */
  apiKey?: string | undefined;
  /** API origin. Defaults to AXIOLO_BASE_URL, then https://compressor.axiolo.com. */
  baseUrl?: string | undefined;
  /** Most API requests in flight at once. Defaults to 4. */
  concurrency?: number | undefined;
  /** Retries after network errors and 5xx answers. Defaults to 3. */
  retries?: number | undefined;
  /** Set image.service to the Axiolo service. Defaults to true. */
  imageService?: boolean | undefined;
  /** When the API fails: `sharp` (default) uses Astro's Sharp service, `error` fails the build. */
  fallback?: 'sharp' | 'error' | undefined;
  /** Use the API during `astro dev`. Defaults to false, so dev uses Sharp and spends no credits. */
  dev?: boolean | undefined;
  /** After the build, compress JPEG, PNG, GIF and SVG files the image service didn't handle. Defaults to true. */
  sweep?: boolean | undefined;
  /** Include PDFs in the build output pass. Defaults to false. */
  pdf?: boolean | undefined;
  /** PDF preset for the build output pass. Defaults to `prepress`. */
  pdfPreset?: PdfPreset | undefined;
  /** Folder for the local result cache and manifest. Defaults to `<cacheDir>/axiolo`. */
  cacheDir?: string | undefined;
}

interface AxioloEnv {
  AXIOLO_API_KEY?: string | undefined;
  AXIOLO_BASE_URL?: string | undefined;
}

/**
 * Read AXIOLO_* variables from .env files with Vite's loadEnv, the way Astro reads them
 * for pages. Astro doesn't put .env values in process.env for integrations.
 */
async function loadAxioloEnv(root: URL, command: string): Promise<AxioloEnv> {
  try {
    const specifier = 'vite';
    const vite = (await import(specifier)) as {
      loadEnv?: (
        mode: string,
        envDir: string,
        prefixes: string
      ) => Record<string, string>;
    };
    const mode = command === 'dev' ? 'development' : 'production';
    return vite.loadEnv?.(mode, fileURLToPath(root), 'AXIOLO_') ?? {};
  } catch {
    return {};
  }
}

function logResult(
  logger: AstroIntegrationLogger,
  dir: string,
  result: FileResult
): void {
  const path = relative(dir, result.path);
  if (result.status === 'optimized') {
    logger.info(
      `${path}: ${formatBytes(result.originalSize)} -> ${formatBytes(result.size)}, saved ${formatBytes(result.savedBytes)} (${savedPercent(result.originalSize, result.size)}%)`
    );
  } else if (result.status === 'error' && result.error?.code !== 'not_sent') {
    logger.warn(`${path}: ${result.error?.message ?? 'failed'}`);
  }
}

interface SweepOptions {
  dir: string;
  logger: AstroIntegrationLogger;
  options: AxioloOptions;
  cacheDir: string;
  baseUrl: string | undefined;
}

/** Compress the build output's images (and PDFs) in place with lossless same-format passes. */
async function sweepBuildOutput({
  dir,
  logger,
  options,
  cacheDir,
  baseUrl,
}: SweepOptions): Promise<void> {
  const { apiKey, stickyFailure } = sharedState();
  if (!apiKey) {
    logger.warn(
      `Skipped compressing the build output: no API key. Set AXIOLO_API_KEY. Create a key at ${SETTINGS_URL}.`
    );
    return;
  }
  if (stickyFailure && FATAL_ERROR_CODES.has(stickyFailure)) {
    // The image service already hit an error that every request would repeat
    logger.warn(`Skipped compressing the build output after a ${stickyFailure} error.`);
    return;
  }
  const files = await findFiles([dir], { pdf: options.pdf === true });
  if (files.length === 0) return;

  const client = createClient({
    apiKey,
    baseUrl,
    concurrency: options.concurrency,
    retries: options.retries,
    cacheDir: join(cacheDir, 'results'),
  });
  const manifest = await OutputManifest.load(cacheDir);
  logger.info(`Compressing ${files.length} files in the build output`);
  const results = await optimizeFiles(client, files, {
    concurrency: options.concurrency,
    pdfPreset: options.pdfPreset ?? 'prepress',
    manifest,
    // Files the image service wrote in this build are already compressed
    skip: (hash) => isRegisteredOutput(hash),
    onResult: (result) => logResult(logger, dir, result),
  });
  try {
    await manifest.save();
  } catch (error) {
    logger.warn(
      `Couldn't save ${manifest.path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const totals = summarizeResults(results);
  const notSent = results.filter((result) => result.error?.code === 'not_sent').length;
  const parts = [
    `Saved ${formatBytes(totals.savedBytes)} across ${totals.optimized} of ${totals.files} files`,
  ];
  if (totals.notSmaller > 0)
    parts.push(`${totals.notSmaller} already as small as they get`);
  if (totals.skipped > 0) parts.push(`${totals.skipped} already compressed`);
  if (totals.errors - notSent > 0) parts.push(`${totals.errors - notSent} failed`);
  if (notSent > 0) parts.push(`${notSent} not sent after an earlier error`);
  logger.info(`${parts.join(', ')}.`);
}

/**
 * Compress Astro images with the Axiolo API.
 *
 * Sets the image service to `@axiolo/astro/service` and, after the build, compresses
 * the images Astro copied as they are (from public/, for example) without changing
 * their names or formats.
 */
export default function axiolo(options: AxioloOptions = {}): AstroIntegration {
  let cacheDir = '';
  let baseUrl: string | undefined;
  return {
    name: '@axiolo/astro',
    hooks: {
      'astro:config:setup': async ({ config, command, updateConfig }) => {
        resetBuildState();
        clearRegisteredOutputs();
        const env =
          options.apiKey && options.baseUrl
            ? {}
            : await loadAxioloEnv(config.root, command);
        const apiKey = (
          options.apiKey ??
          process.env.AXIOLO_API_KEY ??
          env.AXIOLO_API_KEY
        )?.trim();
        // Kept in memory only: Astro can write image.service.config into build output
        sharedState().apiKey = apiKey ? apiKey : undefined;
        baseUrl =
          options.baseUrl ??
          (process.env.AXIOLO_BASE_URL || env.AXIOLO_BASE_URL || undefined);
        cacheDir = options.cacheDir
          ? resolve(fileURLToPath(config.root), options.cacheDir)
          : fileURLToPath(new URL('axiolo/', config.cacheDir));

        if (options.imageService !== false) {
          const serviceConfig: AxioloServiceConfig = {
            fallback: options.fallback ?? 'sharp',
            dev: options.dev ?? false,
            command,
          };
          if (baseUrl) serviceConfig.baseUrl = baseUrl;
          if (options.concurrency !== undefined)
            serviceConfig.concurrency = options.concurrency;
          if (options.retries !== undefined) serviceConfig.retries = options.retries;
          updateConfig({
            image: {
              service: { entrypoint: '@axiolo/astro/service', config: serviceConfig },
            },
          });
        }
      },
      'astro:build:done': async ({ dir, logger }) => {
        if (options.sweep === false) return;
        await sweepBuildOutput({
          dir: fileURLToPath(dir),
          logger,
          options,
          cacheDir,
          baseUrl,
        });
      },
    },
  };
}
