import { LocalCache } from './cache.js';
import {
  DEFAULT_BASE_URL,
  MAX_WIDTHS_PER_SET,
  SETTINGS_URL,
  normalizeBaseUrl,
} from './constants.js';
import { AxioloError } from './errors.js';
import { detectFormat } from './format.js';
import { sha256Hex } from './hash.js';
import { Semaphore } from './semaphore.js';
import { sleep } from './sleep.js';
import type {
  AxioloClient,
  CacheStatus,
  ClientOptions,
  CompressOptions,
  CompressPdfOptions,
  CompressPdfResult,
  CompressResult,
  CompressVariantsOptions,
  CompressVariantsResult,
  Fit,
  OutputFormat,
  PdfPreset,
  VariantCopy,
  VariantOutputFormat,
  VariantSet,
} from './types.js';
import { VERSION } from './version.js';

/** Sent as the User-Agent header on every request. */
export const USER_AGENT = `axiolo-image-js/${VERSION}`;

/** quality_level values the PDF endpoint takes for each preset. */
export const PDF_PRESETS: Readonly<Record<PdfPreset, number>> = {
  default: 0,
  prepress: 1,
  printer: 2,
  ebook: 3,
  screen: 4,
};

const OUTPUT_FORMATS: ReadonlySet<string> = new Set<OutputFormat>([
  'auto',
  'webp',
  'avif',
  'jpeg',
  'png',
  'jxl',
  'gif',
  'svg',
]);
const VARIANT_FORMATS: ReadonlySet<string> = new Set<VariantOutputFormat>([
  'avif',
  'jxl',
  'webp',
  'jpeg',
  'png',
]);
/** Sets the API takes in one request. */
const MAX_SETS_PER_REQUEST = 10;
const FITS: ReadonlySet<string> = new Set<Fit>([
  'inside',
  'cover',
  'contain',
  'fill',
  'outside',
]);
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([500, 502, 503, 504]);
const RETRY_BASE_DELAY_MS = 500;
const MAX_RATE_LIMIT_WAITS = 5;
const DEFAULT_RETRY_AFTER_SECONDS = 60;
const MIME_FORMATS: Readonly<Record<string, string>> = {
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/jxl': 'jxl',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

interface HttpResponse {
  status: number;
  headers: Headers;
  body: Uint8Array;
}

interface RequestSpec {
  method: 'GET' | 'POST';
  url: string;
  /** Builds a fresh body for every attempt. */
  form?: () => FormData;
  /** Send the API key. True unless the URL is on another origin. */
  auth?: boolean;
}

interface NormalizedCompressOptions {
  format: OutputFormat;
  quality: number;
  lossless: boolean;
  stripMetadata: boolean;
  width: number | undefined;
  height: number | undefined;
  fit: Fit | undefined;
  position: string | undefined;
}

type CompressMeta = Omit<CompressResult, 'data' | 'cache'>;
type CompressPdfMeta = Omit<CompressPdfResult, 'data'>;

interface ErrorInfo {
  message?: string | undefined;
  errorCode?: string | undefined;
  creditsRequired?: number | undefined;
  creditsAvailable?: number | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function decodeText(body: Uint8Array): string {
  return new TextDecoder().decode(body);
}

function parseJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(decodeText(body)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Pull a message, error code and credit numbers out of an error body.
 *
 * FastAPI wraps errors as {"detail": ...}. The detail can be a plain message, a list of
 * validation errors, or (for 402) another JSON document encoded as a string.
 */
function readErrorValue(value: unknown, depth: number): ErrorInfo {
  if (depth > 3) return {};
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{')) {
      try {
        return readErrorValue(JSON.parse(trimmed) as unknown, depth + 1);
      } catch {
        // Not JSON after all: use it as the message
      }
    }
    return trimmed ? { message: trimmed } : {};
  }
  if (Array.isArray(value)) {
    const messages = value
      .map((item) =>
        isRecord(item) && typeof item.msg === 'string' ? item.msg : undefined
      )
      .filter((message): message is string => message !== undefined);
    return messages.length > 0 ? { message: messages.join('. ') } : {};
  }
  if (!isRecord(value)) return {};
  const inner =
    value.detail === undefined ? {} : readErrorValue(value.detail, depth + 1);
  return {
    message:
      inner.message ?? (typeof value.message === 'string' ? value.message : undefined),
    errorCode:
      (typeof value.error_code === 'string' ? value.error_code : undefined) ??
      inner.errorCode,
    creditsRequired: toNumber(value.credits_required) ?? inner.creditsRequired,
    creditsAvailable: toNumber(value.credits_available) ?? inner.creditsAvailable,
  };
}

function readErrorInfo(body: Uint8Array): ErrorInfo {
  const text = decodeText(body).trim();
  if (!text) return {};
  try {
    return readErrorValue(JSON.parse(text) as unknown, 0);
  } catch {
    return { message: text.slice(0, 500) };
  }
}

/** Turn a non-success response into an AxioloError with the right code. */
function errorFromResponse(response: HttpResponse): AxioloError {
  const { status } = response;
  const info = readErrorInfo(response.body);
  const errorCode = response.headers.get('x-error-code') ?? info.errorCode;
  if (status === 401 || status === 403) {
    return new AxioloError(
      'unauthorized',
      `${info.message ?? 'The API key was rejected.'} Check your key at ${SETTINGS_URL}.`,
      { status }
    );
  }
  if (status === 402) {
    const needs =
      info.creditsRequired === undefined
        ? ''
        : ` This file needs ${info.creditsRequired} credits and the account has ${info.creditsAvailable ?? 0}.`;
    return new AxioloError(
      'insufficient_credits',
      `${info.message ?? 'Insufficient credits.'}${needs}`,
      {
        status,
        creditsRequired: info.creditsRequired,
        creditsAvailable: info.creditsAvailable,
      }
    );
  }
  if (status === 422) {
    if (errorCode === 'not_smaller') {
      return new AxioloError(
        'not_smaller',
        info.message ?? 'The file is already as small as it gets.',
        { status }
      );
    }
    return new AxioloError(
      'compression_failed',
      info.message ?? 'Compression failed.',
      {
        status,
      }
    );
  }
  if (status === 429) {
    return new AxioloError(
      'monthly_limit_exceeded',
      info.message ?? 'The monthly compression limit was reached.',
      { status }
    );
  }
  if (status >= 500) {
    return new AxioloError(
      'server',
      `The server answered ${status}${info.message ? `: ${info.message}` : '.'}`,
      { status }
    );
  }
  return new AxioloError(
    'invalid_request',
    info.message ?? `The server rejected the request (HTTP ${status}).`,
    { status }
  );
}

/** Seconds from a Retry-After header: a number of seconds or an HTTP date. */
function parseRetryAfter(value: string): number {
  const seconds = Number(value.trim());
  if (value.trim() !== '' && Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, (date - Date.now()) / 1000);
  return DEFAULT_RETRY_AFTER_SECONDS;
}

/** Exponential backoff with jitter: 500 ms, 1 s, 2 s and so on, plus up to 500 ms. */
function backoffDelay(attempt: number): number {
  return RETRY_BASE_DELAY_MS * 2 ** attempt + Math.random() * RETRY_BASE_DELAY_MS;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
    return `${error.message}${cause}`;
  }
  return String(error);
}

function invalidOption(message: string): AxioloError {
  return new AxioloError('invalid_request', message);
}

function checkPositiveInteger(
  name: string,
  value: number | undefined
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 1) {
    throw invalidOption(`${name} must be a positive integer, got ${String(value)}.`);
  }
  return value;
}

function normalizeCompressOptions(options: CompressOptions): NormalizedCompressOptions {
  const rawFormat = String(options.format ?? '').toLowerCase();
  const format = rawFormat === 'jpg' ? 'jpeg' : rawFormat;
  if (!OUTPUT_FORMATS.has(format)) {
    throw invalidOption(
      `format must be one of ${[...OUTPUT_FORMATS].join(', ')}, got "${String(options.format)}".`
    );
  }
  const quality = options.quality ?? 80;
  if (!Number.isInteger(quality) || quality < 0 || quality > 100) {
    throw invalidOption(
      `quality must be an integer from 0 to 100, got ${String(quality)}.`
    );
  }
  if (options.fit !== undefined && !FITS.has(options.fit)) {
    throw invalidOption(
      `fit must be one of ${[...FITS].join(', ')}, got "${String(options.fit)}".`
    );
  }
  const position = options.position?.trim();
  return {
    format: format as OutputFormat,
    quality,
    lossless: options.lossless ?? false,
    stripMetadata: options.stripMetadata ?? true,
    width: checkPositiveInteger('width', options.width),
    height: checkPositiveInteger('height', options.height),
    fit: options.fit,
    position: position ? position : undefined,
  };
}

/** Form fields for POST /api/imagecompress/sync, without the file. */
function compressFields(
  options: NormalizedCompressOptions,
  sourceSha256: string
): Array<[string, string]> {
  const fields: Array<[string, string]> = [
    ['source_sha256', sourceSha256],
    ['output_format', options.format],
    ['quality', String(options.quality)],
    ['lossless', String(options.lossless)],
    ['strip_metadata', String(options.stripMetadata)],
  ];
  if (options.width !== undefined || options.height !== undefined) {
    fields.push(['resize_mode', 'pixels']);
    if (options.width !== undefined)
      fields.push(['resize_width', String(options.width)]);
    if (options.height !== undefined)
      fields.push(['resize_height', String(options.height)]);
    if (options.fit !== undefined) fields.push(['resize_fit', options.fit]);
    if (options.position !== undefined)
      fields.push(['resize_position', options.position]);
  }
  return fields;
}

function buildForm(
  fields: ReadonlyArray<readonly [string, string]>,
  file?: { data: Uint8Array; filename: string }
): FormData {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  if (file)
    form.append(
      'file',
      new Blob([file.data as Uint8Array<ArrayBuffer>]),
      file.filename
    );
  return form;
}

function defaultFilename(input: Uint8Array, fallback: string): string {
  const format = detectFormat(input);
  return format
    ? `${fallback}.${format === 'jpeg' ? 'jpg' : format}`
    : `${fallback}.bin`;
}

function intHeader(headers: Headers, name: string): number | undefined {
  const value = toNumber(headers.get(name));
  return value === undefined ? undefined : Math.round(value);
}

function readCompressResult(
  response: HttpResponse,
  originalSize: number,
  requestedFormat: OutputFormat
): CompressResult {
  const { headers, body } = response;
  const contentType =
    headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  const format =
    headers.get('x-output-format')?.trim() ||
    MIME_FORMATS[contentType] ||
    requestedFormat;
  const cacheHeader = headers.get('x-cache')?.trim().toUpperCase();
  const cache: CacheStatus =
    cacheHeader === 'HIT' || cacheHeader === 'STALE' || cacheHeader === 'BYPASS'
      ? cacheHeader
      : 'MISS';
  const result: CompressResult = {
    data: body,
    format,
    cache,
    originalSize: intHeader(headers, 'x-original-size') ?? originalSize,
    compressedSize: intHeader(headers, 'x-compressed-size') ?? body.length,
  };
  const width = intHeader(headers, 'x-width');
  const height = intHeader(headers, 'x-height');
  const formatReason = headers.get('x-format-reason')?.trim();
  if (width !== undefined) result.width = width;
  if (height !== undefined) result.height = height;
  if (formatReason) result.formatReason = formatReason;
  return result;
}

interface NormalizedVariantSet {
  format: VariantOutputFormat;
  quality: number;
  widths: Array<number | null>;
}

/** Check the sets and split width lists longer than the API takes into several sets. */
function normalizeVariantSets(sets: readonly VariantSet[]): NormalizedVariantSet[] {
  if (sets.length === 0) throw invalidOption('sets must list at least one set.');
  const normalized: NormalizedVariantSet[] = [];
  for (const set of sets) {
    const rawFormat = String(set.format).toLowerCase();
    const format = rawFormat === 'jpg' ? 'jpeg' : rawFormat;
    if (!VARIANT_FORMATS.has(format)) {
      throw invalidOption(
        `A set's format must be one of ${[...VARIANT_FORMATS].join(', ')}, got "${String(set.format)}".`
      );
    }
    if (!Number.isInteger(set.quality) || set.quality < 0 || set.quality > 100) {
      throw invalidOption(
        `quality must be an integer from 0 to 100, got ${String(set.quality)}.`
      );
    }
    const widths = [...new Set(set.widths)];
    if (widths.length === 0) throw invalidOption('A set must list at least one width.');
    for (const width of widths) {
      if (width !== null) checkPositiveInteger('width', width);
    }
    for (let start = 0; start < widths.length; start += MAX_WIDTHS_PER_SET) {
      normalized.push({
        format: format as VariantOutputFormat,
        quality: set.quality,
        widths: widths.slice(start, start + MAX_WIDTHS_PER_SET),
      });
    }
  }
  return normalized;
}

function readCacheStatus(value: unknown): CacheStatus | undefined {
  return value === 'HIT' || value === 'MISS' || value === 'STALE' || value === 'BYPASS'
    ? value
    : undefined;
}

/** The copies in a variants response, in the order of its sets. */
function readVariantCopies(body: Record<string, unknown>): VariantCopy[] {
  const copies: VariantCopy[] = [];
  const sets = Array.isArray(body.sets) ? body.sets : [];
  for (const set of sets) {
    if (!isRecord(set) || !Array.isArray(set.copies)) continue;
    const format = set.format as VariantOutputFormat;
    const quality = toNumber(set.quality) ?? 0;
    for (const item of set.copies) {
      if (!isRecord(item)) continue;
      const status =
        item.status === 'ready' || item.status === 'not_smaller'
          ? item.status
          : 'failed';
      const copy: VariantCopy = {
        format,
        quality,
        width: toNumber(item.width) ?? null,
        status,
      };
      const cache = readCacheStatus(item.cache);
      if (cache) copy.cache = cache;
      const size = toNumber(item.size);
      if (size !== undefined) copy.size = size;
      if (typeof item.error === 'string') copy.error = item.error;
      else if (status === 'failed') copy.error = 'Compression failed.';
      copies.push(copy);
    }
  }
  return copies;
}

/** What a variants response counted, less what it gave back. */
function netCharge(body: Record<string, unknown>): {
  compressions: number;
  credits: number;
} {
  const returned = isRecord(body.returned) ? body.returned : {};
  return {
    compressions:
      (toNumber(body.compressions) ?? 0) - (toNumber(returned.compressions) ?? 0),
    credits: (toNumber(body.credits) ?? 0) - (toNumber(returned.credits) ?? 0),
  };
}

function presetForLevel(level: unknown): PdfPreset | undefined {
  const value = toNumber(level);
  const match = Object.entries(PDF_PRESETS).find(([, number]) => number === value);
  return match ? (match[0] as PdfPreset) : undefined;
}

function checkNonNegativeInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(
      `${name} must be a non-negative integer, got ${String(value)}`
    );
  }
  return value;
}

class Client implements AxioloClient {
  readonly baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #retries: number;
  readonly #semaphore: Semaphore;
  readonly #cache: LocalCache<CompressMeta | CompressPdfMeta> | undefined;
  readonly #fetch: typeof globalThis.fetch;
  readonly #pollIntervalMs: number;
  readonly #requestTimeoutMs: number;
  readonly #maxWaitMs: number;

  constructor(options: ClientOptions) {
    const apiKey = (options.apiKey ?? process.env.AXIOLO_API_KEY)?.trim();
    this.#apiKey = apiKey ? apiKey : undefined;
    this.baseUrl = normalizeBaseUrl(
      options.baseUrl ?? (process.env.AXIOLO_BASE_URL || DEFAULT_BASE_URL)
    );
    this.#retries = checkNonNegativeInteger('retries', options.retries ?? 3);
    this.#semaphore = new Semaphore(options.concurrency ?? 4);
    this.#cache = options.cacheDir ? new LocalCache(options.cacheDir) : undefined;
    const customFetch = options.fetch;
    // Look the global up on every call, so a fetch replaced later is still used
    this.#fetch = customFetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#pollIntervalMs = checkNonNegativeInteger(
      'pollIntervalMs',
      options.pollIntervalMs ?? 2000
    );
    this.#requestTimeoutMs = checkNonNegativeInteger(
      'requestTimeoutMs',
      options.requestTimeoutMs ?? 120_000
    );
    this.#maxWaitMs = checkNonNegativeInteger(
      'maxWaitMs',
      options.maxWaitMs ?? 600_000
    );
  }

  async compress(input: Uint8Array, options: CompressOptions): Promise<CompressResult> {
    const normalized = normalizeCompressOptions(options);
    const sourceSha256 = sha256Hex(input);
    const cacheKey = this.#imageCacheKey(sourceSha256, normalized);

    const cached = await this.#cache?.get(cacheKey);
    if (cached)
      return { ...(cached.meta as CompressMeta), data: cached.data, cache: 'LOCAL' };

    this.#requireApiKey();
    const url = `${this.baseUrl}/api/imagecompress/sync`;
    const fields = compressFields(normalized, sourceSha256);
    const file = {
      data: input,
      filename: options.filename ?? defaultFilename(input, 'image'),
    };

    // Ask for a cached result by hash first, so a known image is never uploaded again
    let response = await this.#request({
      method: 'POST',
      url,
      form: () => buildForm(fields),
    });
    if (response.status === 404) {
      response = await this.#uploadUntilDone(url, fields, file);
    }
    if (response.status !== 200) throw errorFromResponse(response);

    const result = readCompressResult(response, input.length, normalized.format);
    const { data, cache, ...meta } = result;
    // A STALE result is about to be replaced on the server, so ask again next time
    if (cache !== 'STALE') await this.#cache?.set(cacheKey, data, meta);
    return result;
  }

  async compressVariants(
    input: Uint8Array,
    options: CompressVariantsOptions
  ): Promise<CompressVariantsResult> {
    const sets = normalizeVariantSets(options.sets);
    const sourceSha256 = sha256Hex(input);
    const local = await this.#localVariants(sourceSha256, sets, options);
    if (local) return { sourceSha256, compressions: 0, credits: 0, copies: local };

    this.#requireApiKey();
    const file = {
      data: input,
      filename: options.filename ?? defaultFilename(input, 'image'),
    };
    const result: CompressVariantsResult = {
      sourceSha256,
      compressions: 0,
      credits: 0,
      copies: [],
    };
    for (let start = 0; start < sets.length; start += MAX_SETS_PER_REQUEST) {
      const fields: Array<[string, string]> = [
        ['sets', JSON.stringify(sets.slice(start, start + MAX_SETS_PER_REQUEST))],
        ['source_sha256', sourceSha256],
        ['lossless', String(options.lossless ?? false)],
        ['strip_metadata', String(options.stripMetadata ?? true)],
      ];
      const body = await this.#variantsUntilDone(fields, file, result);
      result.copies.push(...readVariantCopies(body));
    }
    return result;
  }

  async compressPdf(
    input: Uint8Array,
    options: CompressPdfOptions = {}
  ): Promise<CompressPdfResult> {
    const preset = options.preset ?? 'prepress';
    const level = PDF_PRESETS[preset];
    if (level === undefined) {
      throw invalidOption(
        `preset must be one of ${Object.keys(PDF_PRESETS).join(', ')}, got "${String(preset)}".`
      );
    }
    const sourceSha256 = sha256Hex(input);
    const cacheKey = `${sourceSha256}-${sha256Hex(
      JSON.stringify({ kind: 'pdf', baseUrl: this.baseUrl, preset })
    ).slice(0, 16)}`;
    const cached = await this.#cache?.get(cacheKey);
    if (cached) return { ...(cached.meta as CompressPdfMeta), data: cached.data };

    this.#requireApiKey();
    const file = { data: input, filename: options.filename ?? 'document.pdf' };
    const response = await this.#request({
      method: 'POST',
      url: `${this.baseUrl}/api/pdfcompress?quality_level=${level}`,
      form: () => buildForm([], file),
    });
    if (response.status !== 200) throw errorFromResponse(response);

    const body = parseJson(response.body);
    if (!isRecord(body) || typeof body.file_url !== 'string') {
      throw new AxioloError('server', 'The PDF response had no file_url.', {
        status: response.status,
      });
    }
    const fileUrl = new URL(body.file_url, `${this.baseUrl}/`);
    const download = await this.#request({
      method: 'GET',
      url: fileUrl.href,
      // Only send the key back to the API's own origin
      auth: fileUrl.origin === new URL(this.baseUrl).origin,
    });
    if (download.status !== 200) throw errorFromResponse(download);

    const meta: CompressPdfMeta = {
      originalSize: toNumber(body.original_size) ?? input.length,
      compressedSize: toNumber(body.compressed_size) ?? download.body.length,
      formFieldsKept: body.form_fields_kept === true,
      presetUsed: presetForLevel(body.quality_level) ?? preset,
      imagesDownsampled: body.images_downsampled === true,
    };
    await this.#cache?.set(cacheKey, download.body, meta);
    return { data: download.body, ...meta };
  }

  /** Local cache key for an image result: the input hash plus a hash of the options. */
  #imageCacheKey(sourceSha256: string, normalized: NormalizedCompressOptions): string {
    return `${sourceSha256}-${sha256Hex(
      JSON.stringify({ kind: 'image', baseUrl: this.baseUrl, ...normalized })
    ).slice(0, 16)}`;
  }

  /**
   * Every copy from the local cache, under the keys `compress` uses for the same options,
   * or undefined when any copy is missing. Builds with a full cache then send nothing.
   */
  async #localVariants(
    sourceSha256: string,
    sets: NormalizedVariantSet[],
    options: CompressVariantsOptions
  ): Promise<VariantCopy[] | undefined> {
    if (!this.#cache) return undefined;
    const copies: VariantCopy[] = [];
    for (const { format, quality, widths } of sets) {
      for (const width of widths) {
        const normalized = normalizeCompressOptions({
          format,
          quality,
          lossless: options.lossless ?? false,
          stripMetadata: options.stripMetadata ?? true,
          width: width ?? undefined,
        });
        const entry = await this.#cache.get(
          this.#imageCacheKey(sourceSha256, normalized)
        );
        if (!entry) return undefined;
        copies.push({
          format,
          quality,
          width,
          status: 'ready',
          cache: 'LOCAL',
          size: entry.data.length,
        });
      }
    }
    return copies;
  }

  #requireApiKey(): void {
    if (!this.#apiKey) {
      throw new AxioloError(
        'missing_api_key',
        `No Axiolo API key. Set AXIOLO_API_KEY or pass apiKey. Create a key at ${SETTINGS_URL}.`
      );
    }
  }

  /** Upload the file. While the server answers 202, wait for the task and ask again. */
  async #uploadUntilDone(
    url: string,
    fields: Array<[string, string]>,
    file: { data: Uint8Array; filename: string }
  ): Promise<HttpResponse> {
    const deadline = Date.now() + this.#maxWaitMs;
    for (;;) {
      const response = await this.#request({
        method: 'POST',
        url,
        form: () => buildForm(fields, file),
      });
      if (response.status !== 202) return response;
      const body = parseJson(response.body);
      const location = response.headers.get('location') ?? '';
      const taskId =
        isRecord(body) && typeof body.task_id === 'string'
          ? body.task_id
          : location.split('/').findLast(Boolean);
      if (!taskId) {
        throw new AxioloError('server', 'The server answered 202 without a task_id.', {
          status: 202,
        });
      }
      // Once the task is done, the same upload attaches to it and returns the bytes
      // without charging again
      await this.#waitForTask(taskId, deadline);
    }
  }

  /**
   * Ask for copies by hash, and upload the file only when the API needs it. While the API
   * answers 202, ask again: that waits on the copies already being made, at no charge.
   * Adds what each answer counted to `totals`.
   */
  async #variantsUntilDone(
    fields: Array<[string, string]>,
    file: { data: Uint8Array; filename: string },
    totals: CompressVariantsResult
  ): Promise<Record<string, unknown>> {
    const url = `${this.baseUrl}/api/imagecompress/variants`;
    const deadline = Date.now() + this.#maxWaitMs;
    for (;;) {
      let response = await this.#request({
        method: 'POST',
        url,
        form: () => buildForm(fields),
      });
      if (response.status === 404) {
        response = await this.#request({
          method: 'POST',
          url,
          form: () => buildForm(fields, file),
        });
      }
      if (response.status !== 200 && response.status !== 202) {
        throw errorFromResponse(response);
      }
      const body = parseJson(response.body);
      if (!isRecord(body)) {
        throw new AxioloError('server', 'The copies response had no JSON body.', {
          status: response.status,
        });
      }
      const charge = netCharge(body);
      totals.compressions += charge.compressions;
      totals.credits += charge.credits;
      if (response.status === 200) return body;
      if (Date.now() >= deadline) {
        throw new AxioloError(
          'timeout',
          `The copies didn't finish within ${Math.round(this.#maxWaitMs / 1000)} seconds.`
        );
      }
      await sleep(this.#pollIntervalMs);
    }
  }

  /** Poll the status endpoint until the task succeeds. Throws when it fails. */
  async #waitForTask(taskId: string, deadline: number): Promise<void> {
    const url = `${this.baseUrl}/api/imagecompress/status/${encodeURIComponent(taskId)}`;
    for (;;) {
      if (Date.now() >= deadline) {
        throw new AxioloError(
          'timeout',
          `Compression task ${taskId} didn't finish within ${Math.round(this.#maxWaitMs / 1000)} seconds.`,
          { taskId }
        );
      }
      await sleep(this.#pollIntervalMs);
      const response = await this.#request({ method: 'GET', url });
      if (response.status !== 200) throw errorFromResponse(response);
      const body = parseJson(response.body);
      const status = isRecord(body) ? body.status : undefined;
      if (status === 'success') return;
      if (status === 'failed' && isRecord(body)) {
        const message = typeof body.error === 'string' ? body.error : undefined;
        if (body.error_code === 'not_smaller') {
          throw new AxioloError(
            'not_smaller',
            message ?? 'The file is already as small as it gets.',
            { taskId }
          );
        }
        throw new AxioloError('compression_failed', message ?? 'Compression failed.', {
          taskId,
        });
      }
    }
  }

  /**
   * Send one request with retries.
   *
   * Network errors and 5xx answers are retried with backoff. A 429 with Retry-After is
   * the per-minute limit, so it waits and tries again (up to five times). A 429 without
   * it is the monthly limit, which waiting won't fix.
   */
  async #request(spec: RequestSpec): Promise<HttpResponse> {
    let attempt = 0;
    let rateLimitWaits = 0;
    for (;;) {
      let response: HttpResponse;
      try {
        response = await this.#semaphore.run(() => this.#send(spec));
      } catch (error) {
        if (attempt < this.#retries) {
          await sleep(backoffDelay(attempt));
          attempt += 1;
          continue;
        }
        throw new AxioloError(
          'network',
          `Could not reach ${new URL(spec.url).origin}: ${describeError(error)}`,
          { cause: error }
        );
      }

      if (response.status === 429) {
        const retryAfterHeader = response.headers.get('retry-after');
        if (retryAfterHeader === null) throw errorFromResponse(response);
        const retryAfter = parseRetryAfter(retryAfterHeader);
        if (rateLimitWaits >= MAX_RATE_LIMIT_WAITS) {
          throw new AxioloError(
            'rate_limited',
            `Still rate limited after ${MAX_RATE_LIMIT_WAITS} waits. Try again in a minute.`,
            { status: 429, retryAfter }
          );
        }
        rateLimitWaits += 1;
        await sleep(retryAfter * 1000);
        continue;
      }

      if (RETRYABLE_STATUSES.has(response.status) && attempt < this.#retries) {
        await sleep(backoffDelay(attempt));
        attempt += 1;
        continue;
      }
      return response;
    }
  }

  /** One HTTP exchange. The whole body is read while holding the concurrency slot. */
  async #send(spec: RequestSpec): Promise<HttpResponse> {
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
    if (spec.auth !== false && this.#apiKey) headers['X-API-Key'] = this.#apiKey;
    const init: RequestInit = {
      method: spec.method,
      headers,
      signal: AbortSignal.timeout(this.#requestTimeoutMs || 120_000),
    };
    if (spec.form) init.body = spec.form();
    const response = await this.#fetch(spec.url, init);
    const body = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, body };
  }
}

/**
 * Create a client for the Axiolo image compression API.
 *
 * The API key defaults to AXIOLO_API_KEY and the base URL to AXIOLO_BASE_URL, then
 * https://compressor.axiolo.com. One client caps its own concurrent requests, so share
 * it across a build.
 */
export function createClient(options: ClientOptions = {}): AxioloClient {
  return new Client(options);
}
