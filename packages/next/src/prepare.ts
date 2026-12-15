/**
 * The build step behind `axiolo-next`: make compressed, resized copies of the images a
 * Next.js site uses, in its public folder, and write the manifest the Image component
 * reads. Node.js only.
 *
 * @module
 */
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';

import {
  COPY_SET_UNITS,
  FATAL_ERROR_CODES,
  MAX_WIDTHS_PER_SET,
  detectFormat,
  imageSize,
  isAnimated,
  isAxioloError,
  sha256Hex,
  walkFiles,
  writeFileAtomic,
} from '@axiolo/image';
import type { AxioloClient, VariantCopy } from '@axiolo/image';

import {
  EXTENSIONS,
  FALLBACK_FORMATS,
  MANIFEST_VERSION,
  VARIANT_FORMATS,
  staticImageKey,
} from './manifest.js';
import type { ImageManifest, ManifestImage, VariantFormat } from './manifest.js';

/** Widths made by default, each capped at the image's own width. */
export const DEFAULT_WIDTHS: readonly number[] = [384, 640, 1080, 1920, 3840];
/** Formats made by default: AVIF for browsers that show it, WebP for the rest. */
export const DEFAULT_FORMATS: readonly VariantFormat[] = ['avif', 'webp'];
/** next/image's default quality. */
export const DEFAULT_QUALITY = 75;
/**
 * How much lower AVIF's quality number is than the others by default. The API's AVIF
 * encoder (tune=iq) aims higher at the same number: at 1080 pixels wide, AVIF needed
 * about 45 to match WebP 75 on SSIM for a photo, and 35 for a graphic, with files
 * 17 to 26% smaller (measured December 2026).
 */
export const AVIF_QUALITY_OFFSET = 30;

/** The default AVIF quality for a quality setting. */
export function defaultAvifQuality(quality: number): number {
  return Math.max(1, quality - AVIF_QUALITY_OFFSET);
}
/** Folder inside the public folder that holds the copies. */
export const OUTPUT_FOLDER = '_axiolo';
/** Manifest file name, in the project folder. */
export const DEFAULT_MANIFEST = 'axiolo-images.json';

/** A width this close to the image's own width adds little, so it's left out. */
const MIN_WIDTH_STEP = 1.1;
/** Folders that hold build output or dependencies, not the site's own images. */
const SKIPPED_FOLDERS = ['node_modules', 'out', 'dist', 'build', 'coverage'];
const IMAGE_FILE = /\.(?:jpe?g|png|webp|avif)$/i;
const TEXT_FILE = /\.(?:[cm]?[jt]sx?|mdx?|json|ya?ml|html?|toml|astro|vue|svelte)$/i;
const LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
]);
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/** An image file name inside code or content, like the `hero.jpg` in `'../assets/hero.jpg'`. */
const IMAGE_REFERENCE = /[\w@%.-]+\.(?:jpe?g|png|webp|avif)(?!\w)/gi;
/** Files this step writes. Others in the output folder are left alone. */
const OUTPUT_FILE = /^[a-z0-9-]+-[0-9a-f]{12}-\d+\.(?:avif|jxl|webp|jpg|png)$/;
const SOURCE_FORMATS = new Set(['jpeg', 'png', 'webp', 'avif']);

/** What happened to one image. */
export type ImageStatus = 'prepared' | 'partial' | 'failed' | 'skipped' | 'dry_run';

/** One image in the report. */
export interface ImageReport {
  /** Path relative to the project folder. */
  file: string;
  status: ImageStatus;
  /** Formats in the manifest for this image. */
  formats: VariantFormat[];
  /** Formats made but left out because their copies were larger than the fallback's. */
  larger?: VariantFormat[] | undefined;
  /** Widths made in each of those formats. */
  widths: number[];
  /**
   * Compressions counted toward the account's monthly limit. Each format the API made
   * copies in counts as COPY_SET_UNITS for that format (AVIF 2, WebP 1), however many
   * of its widths were missing. Dry runs count what a run would use at most.
   */
  compressions: number;
  /** Copies the API made in this run. Dry runs count the ones they would ask for. */
  compressed: number;
  /** Copies the API made in an earlier run, from its cache at no cost. */
  cached: number;
  /** Copies already in the output folder, with no request. */
  reused: number;
  /** Size of the source file. */
  originalSize: number;
  /** Size of the largest copy in the fallback format, or 0 when there's none. */
  size: number;
  /** Why the image was skipped, or the first error. */
  reason?: string | undefined;
  error?: { code: string; message: string } | undefined;
}

/** Counts over a run. */
export interface PrepareTotals {
  /** Images the code mentions (every public image with `all`). */
  images: number;
  prepared: number;
  partial: number;
  failed: number;
  skipped: number;
  /** Public images the code doesn't mention, left out without `all`. */
  unreferenced: number;
  /** Compressions counted toward the monthly limit. Dry runs count what a run would use at most. */
  compressions: number;
  /** Copies the API made. Dry runs count the ones they would ask for. */
  compressed: number;
  cached: number;
  reused: number;
  /** Old copies deleted from the output folder. */
  removed: number;
  originalBytes: number;
  bytes: number;
}

/** What prepareImages returns. */
export interface PrepareResult {
  manifest: ImageManifest;
  images: ImageReport[];
  totals: PrepareTotals;
  /** Set when an error stopped all further requests, like a used-up monthly limit. */
  stopped?: { code: string; message: string } | undefined;
}

/** Options for prepareImages. */
export interface PrepareOptions {
  /** The Next.js project folder. */
  root: string;
  /** API client. Without one, only copies already on disk are used. */
  client?: AxioloClient | undefined;
  /** Folder Next.js serves at the site root. Defaults to `public`. */
  publicDir?: string | undefined;
  /** Manifest to write. Defaults to `axiolo-images.json`. */
  manifestPath?: string | undefined;
  /** Widths to make. Defaults to DEFAULT_WIDTHS. */
  widths?: readonly number[] | undefined;
  /** Formats from the smallest files to the widest support. Defaults to DEFAULT_FORMATS. */
  formats?: readonly VariantFormat[] | undefined;
  /** 0 to 100. Defaults to 75. */
  quality?: number | undefined;
  /** 0 to 100 for AVIF copies. Defaults to `quality` minus 30, which looks about the same. */
  avifQuality?: number | undefined;
  /** The site's next.config `basePath`, if it has one. */
  basePath?: string | undefined;
  /** Prepare every image in the public folder, not only the ones the code mentions. */
  all?: boolean | undefined;
  /** Images worked on at once. The client limits requests on its own. Defaults to 4. */
  concurrency?: number | undefined;
  /** Count what would be sent, without requests or writes. */
  dryRun?: boolean | undefined;
  /** Called as each image finishes. */
  onImage?: ((report: ImageReport) => void) | undefined;
}

interface Source {
  path: string;
  /** URL path for files in the public folder. */
  publicKey: string | undefined;
}

interface Job {
  sources: Source[];
  keys: Set<string>;
  data: Uint8Array;
  format: string;
  /** Upright width: what the API resizes and what browsers show. */
  width: number;
  /** Shared start of the copies' file names, like `hero-1a2b3c4d5e6f`. */
  stem: string;
  skipReason?: string | undefined;
}

/** Check a format list: known formats, no repeats, and a fallback every browser shows last. */
export function checkFormats(formats: readonly string[]): VariantFormat[] {
  const checked: VariantFormat[] = [];
  for (const format of formats) {
    const normalized = format === 'jpg' ? 'jpeg' : format;
    if (!(VARIANT_FORMATS as readonly string[]).includes(normalized)) {
      throw new TypeError(
        `Unknown format "${format}". Use ${VARIANT_FORMATS.join(', ')}.`
      );
    }
    if (checked.includes(normalized as VariantFormat)) {
      throw new TypeError(`Format "${format}" is listed twice.`);
    }
    checked.push(normalized as VariantFormat);
  }
  const last = checked.at(-1);
  if (!last || !FALLBACK_FORMATS.includes(last)) {
    throw new TypeError(
      `The last format is the one every browser gets, so it must be ${FALLBACK_FORMATS.join(', ')}.`
    );
  }
  return checked;
}

/**
 * The widths to make for an image `own` pixels wide: each listed width that's clearly
 * smaller, then the image's own width. Images are never enlarged.
 */
export function planWidths(widths: readonly number[], own: number): number[] {
  const smaller = [...new Set(widths)]
    .filter((width) => width * MIN_WIDTH_STEP <= own)
    .toSorted((a, b) => a - b);
  return [...smaller, own];
}

/** Lowercase file name stem with anything but letters and digits turned into dashes. */
function slug(path: string): string {
  const stem = basename(path, extname(path))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return stem || 'image';
}

function toUrlPath(path: string): string {
  return path.split(sep).join('/');
}

function normalizeBasePath(basePath: string | undefined): string {
  const trimmed = (basePath ?? '').trim().replace(/\/+$/, '');
  if (trimmed === '') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * File names of the images mentioned in the project's code and content. The manifest
 * names every image it lists, so it's left out, or no image would ever drop out.
 */
async function findReferences(
  root: string,
  exclude: readonly string[],
  manifestPath: string
): Promise<Set<string>> {
  const names = new Set<string>();
  for await (const path of walkFiles(root, { exclude })) {
    const name = basename(path);
    if (!TEXT_FILE.test(name) || LOCKFILES.has(name) || resolve(path) === manifestPath)
      continue;
    try {
      if ((await stat(path)).size > MAX_TEXT_BYTES) continue;
      const text = await readFile(path, 'utf8');
      for (const match of text.matchAll(IMAGE_REFERENCE)) {
        names.add(match[0]);
        try {
          names.add(decodeURIComponent(match[0]));
        } catch {
          // Not percent-encoded after all
        }
      }
    } catch {
      // Unreadable files mention nothing
    }
  }
  return names;
}

async function hasFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Run `task` over `items` with at most `limit` running at once. */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function emptyReport(file: string, originalSize: number): ImageReport {
  return {
    file,
    status: 'failed',
    formats: [],
    widths: [],
    compressions: 0,
    compressed: 0,
    cached: 0,
    reused: 0,
    originalSize,
    size: 0,
  };
}

/** Compressions a set of missing copies counts as, split as the client splits it. */
function setCompressions(format: VariantFormat, missing: number): number {
  return COPY_SET_UNITS[format] * Math.ceil(missing / MAX_WIDTHS_PER_SET);
}

/**
 * Make the copies for every image the site uses and write the manifest.
 *
 * Files in the public folder are prepared when the code mentions their name, or all of
 * them with `all`. Files elsewhere are prepared when the code mentions their name, for
 * `import hero from './hero.jpg'`. Copies already in the output folder are used again
 * without a request, and copies no image needs any more are deleted.
 *
 * An image is in the manifest only when every width of the fallback format exists. A
 * format with a missing width is left out for that image. Errors never throw: they
 * show up in the report, and the Image component hands those images to next/image.
 */
export async function prepareImages(options: PrepareOptions): Promise<PrepareResult> {
  const root = resolve(options.root);
  const publicDir = resolve(root, options.publicDir ?? 'public');
  const outputDir = join(publicDir, OUTPUT_FOLDER);
  const manifestPath = resolve(root, options.manifestPath ?? DEFAULT_MANIFEST);
  const formats = checkFormats(options.formats ?? DEFAULT_FORMATS);
  const fallback = formats.at(-1) as VariantFormat;
  const quality = options.quality ?? DEFAULT_QUALITY;
  const avifQuality = options.avifQuality ?? defaultAvifQuality(quality);
  const basePath = normalizeBasePath(options.basePath);
  const widths = options.widths ?? DEFAULT_WIDTHS;
  const dryRun = options.dryRun === true;

  const skippedFolders = SKIPPED_FOLDERS.map((name) => join(root, name));
  const references = await findReferences(
    root,
    [publicDir, ...skippedFolders],
    manifestPath
  );

  // Find the images to prepare
  const sources: Source[] = [];
  let unreferenced = 0;
  if (await isFolder(publicDir)) {
    for await (const path of walkFiles(publicDir, { exclude: [outputDir] })) {
      if (!IMAGE_FILE.test(path)) continue;
      if (!options.all && !references.has(basename(path))) {
        unreferenced += 1;
        continue;
      }
      sources.push({
        path,
        publicKey: `${basePath}/${toUrlPath(relative(publicDir, path))}`,
      });
    }
  }
  for await (const path of walkFiles(root, {
    exclude: [publicDir, ...skippedFolders],
  })) {
    if (IMAGE_FILE.test(path) && references.has(basename(path))) {
      sources.push({ path, publicKey: undefined });
    }
  }

  // Read them, and group files with the same content into one job
  const reports = new Map<Source, ImageReport>();
  const jobs = new Map<string, Job>();
  const jobOf = new Map<Source, Job>();
  const staticOwners = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const source of sources) {
    const file = relative(root, source.path);
    let data: Uint8Array;
    try {
      data = await readFile(source.path);
    } catch (error) {
      reports.set(source, {
        ...emptyReport(file, 0),
        error: {
          code: 'io',
          message: error instanceof Error ? error.message : String(error),
        },
      });
      continue;
    }
    const skip = (reason: string) =>
      reports.set(source, {
        ...emptyReport(file, data.length),
        status: 'skipped',
        reason,
      });
    const format = detectFormat(data);
    if (!format || !SOURCE_FORMATS.has(format)) {
      skip('not a JPEG, PNG, WebP or AVIF file');
      continue;
    }
    if (isAnimated(data)) {
      skip('animated images stay with next/image');
      continue;
    }
    const size = imageSize(data);
    if (!size) {
      skip("couldn't read the image size");
      continue;
    }
    const hash = sha256Hex(data);
    const id = sha256Hex(`axiolo-next:1:${hash}:q${quality}:a${avifQuality}`).slice(
      0,
      12
    );
    let job = jobs.get(id);
    if (!job) {
      job = {
        sources: [],
        keys: new Set(),
        data,
        format,
        width: size.turned ? size.height : size.width,
        stem: `${slug(source.path)}-${id}`,
      };
      jobs.set(id, job);
    }
    job.sources.push(source);
    jobOf.set(source, job);
    if (source.publicKey) job.keys.add(source.publicKey);
    // Next.js reports imported images at their stored size, before EXIF rotation
    const staticKey = staticImageKey(basename(source.path), size.width, size.height);
    const owner = staticOwners.get(staticKey);
    if (owner === undefined) {
      staticOwners.set(staticKey, id);
      job.keys.add(staticKey);
    } else if (owner !== id) {
      ambiguous.add(staticKey);
    }
  }
  for (const job of jobs.values()) {
    // Deleting the current entry while iterating a Set is safe
    for (const key of job.keys) if (ambiguous.has(key)) job.keys.delete(key);
    if (job.keys.size === 0) {
      job.skipReason =
        'another imported image has the same file name and size, so they look the same to Next.js. Rename one.';
    }
  }

  // Make the copies
  const state: { stopped?: { code: string; message: string } | undefined } = {};
  const entries = new Map<Job, ManifestImage>();
  const jobReports = new Map<Job, ImageReport>();
  const keepFiles = new Set<string>();
  const client = dryRun ? undefined : options.client;
  const qualityOf = (format: VariantFormat) =>
    format === 'avif' ? avifQuality : quality;
  if (!dryRun && jobs.size > 0) await mkdir(outputDir, { recursive: true });

  await eachLimited([...jobs.values()], options.concurrency ?? 4, async (job) => {
    const first = job.sources[0] as Source;
    const report = emptyReport(relative(root, first.path), job.data.length);
    jobReports.set(job, report);
    if (job.skipReason) {
      report.status = 'skipped';
      report.reason = job.skipReason;
      return;
    }
    const planned = planWidths(widths, job.width);
    const fileOf = (format: VariantFormat, width: number) =>
      join(outputDir, `${job.stem}-${width}.${EXTENSIONS[format]}`);
    const made = new Map<VariantFormat, Set<number>>();
    const missing = new Map<VariantFormat, number[]>();
    for (const format of formats) {
      const done = new Set<number>();
      made.set(format, done);
      for (const width of planned) {
        if (await hasFile(fileOf(format, width))) {
          report.reused += 1;
          done.add(width);
        } else {
          missing.set(format, [...(missing.get(format) ?? []), width]);
        }
      }
    }
    if (dryRun) {
      for (const [format, list] of missing) {
        report.compressed += list.length;
        report.compressions += setCompressions(format, list.length);
      }
    } else if (client && !state.stopped && missing.size > 0) {
      const fail = (error: unknown) => {
        const code = isAxioloError(error) ? error.code : 'io';
        const message = error instanceof Error ? error.message : String(error);
        report.error ??= { code, message };
        if (FATAL_ERROR_CODES.has(code)) state.stopped ??= { code, message };
      };
      const filename = basename(first.path);
      // One request makes every missing copy, with at most one upload
      let copies: VariantCopy[] = [];
      try {
        const result = await client.compressVariants(job.data, {
          sets: [...missing].map(([format, list]) => ({
            format,
            quality: qualityOf(format),
            widths: list.map((width) => (width < job.width ? width : null)),
          })),
          lossless: false,
          filename,
        });
        report.compressions += result.compressions;
        copies = result.copies;
      } catch (error) {
        fail(error);
      }
      // Then each ready copy downloads from the API's cache, at no cost
      await Promise.all(
        copies.map(async (copy) => {
          const format = copy.format as VariantFormat;
          const width = copy.width ?? job.width;
          const path = fileOf(format, width);
          try {
            if (
              copy.status === 'not_smaller' &&
              width === job.width &&
              format === job.format
            ) {
              // The source is already as small as this format gets, so it's the copy
              await writeFileAtomic(path, job.data);
              made.get(format)?.add(width);
              return;
            }
            if (copy.status !== 'ready') {
              const code =
                copy.status === 'not_smaller' ? 'not_smaller' : 'compression_failed';
              report.error ??= { code, message: copy.error ?? 'Compression failed.' };
              return;
            }
            const result = await client.compress(job.data, {
              format,
              quality: copy.quality,
              lossless: false,
              width: copy.width ?? undefined,
              filename,
            });
            await writeFileAtomic(path, result.data);
            if (copy.cache === 'MISS' || copy.cache === 'BYPASS')
              report.compressed += 1;
            else report.cached += 1;
            made.get(format)?.add(width);
          } catch (error) {
            fail(error);
          }
        })
      );
    }

    if (dryRun) {
      report.status = 'dry_run';
      report.formats = [...formats];
      report.widths = planned;
      return;
    }
    const complete = formats.filter(
      (format) => made.get(format)?.size === planned.length
    );
    if (!complete.includes(fallback)) {
      report.status = 'failed';
      if (!report.error) {
        report.error = {
          code: client ? 'not_sent' : 'missing_api_key',
          message: client
            ? 'Not sent after an earlier error.'
            : 'No API key, and no copies from an earlier run.',
        };
      }
      return;
    }
    report.status = complete.length === formats.length ? 'prepared' : 'partial';
    // Every finished copy stays on disk, so later runs don't ask for it again
    const bytes = new Map<VariantFormat, number>();
    for (const format of complete) {
      let total = 0;
      for (const width of planned) {
        const name = `${job.stem}-${width}.${EXTENSIONS[format]}`;
        keepFiles.add(name);
        total += await fileSize(join(outputDir, name));
      }
      bytes.set(format, total);
    }
    // Browsers take the first format they can show, so a format goes before the
    // fallback only when its copies are smaller. AVIF can come out larger on smooth images.
    const fallbackBytes = bytes.get(fallback) ?? 0;
    const served = complete.filter(
      (format) => format === fallback || (bytes.get(format) ?? Infinity) < fallbackBytes
    );
    report.formats = served;
    report.widths = planned;
    const larger = complete.filter((format) => !served.includes(format));
    if (larger.length > 0) report.larger = larger;
    const entry: ManifestImage = {
      path: `${basePath}/${OUTPUT_FOLDER}/${job.stem}`,
      formats: Object.fromEntries(served.map((format) => [format, planned])),
    };
    if (job.format === 'jpeg') entry.opaque = true;
    entries.set(job, entry);
    report.size = await fileSize(
      join(outputDir, `${job.stem}-${job.width}.${EXTENSIONS[fallback]}`)
    );
  });

  // One report per source file, in the order they were found
  const images: ImageReport[] = [];
  for (const source of sources) {
    const own = reports.get(source);
    const job = jobOf.get(source);
    const report = own ?? (job ? jobReports.get(job) : undefined);
    if (!report) continue;
    const forSource = { ...report, file: relative(root, source.path) };
    if (job && job.sources[0] !== source) {
      // The first file with the same content did the work
      forSource.compressions = 0;
      forSource.compressed = 0;
      forSource.cached = 0;
      forSource.reused = 0;
    }
    images.push(forSource);
    options.onImage?.(forSource);
  }

  const manifest: ImageManifest = {
    version: MANIFEST_VERSION,
    formats: [...formats],
    images: {},
  };
  const keyed: [string, ManifestImage][] = [];
  for (const [job, entry] of entries)
    for (const key of job.keys) keyed.push([key, entry]);
  keyed.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [key, entry] of keyed) manifest.images[key] = entry;

  let removed = 0;
  if (!dryRun) {
    await mkdir(dirname(manifestPath), { recursive: true });
    await writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const names = await readdir(outputDir).catch(() => [] as string[]);
    for (const name of names) {
      if (OUTPUT_FILE.test(name) && !keepFiles.has(name)) {
        await rm(join(outputDir, name), { force: true });
        removed += 1;
      }
    }
  }

  const totals: PrepareTotals = {
    images: images.length,
    prepared: 0,
    partial: 0,
    failed: 0,
    skipped: 0,
    unreferenced,
    compressions: 0,
    compressed: 0,
    cached: 0,
    reused: 0,
    removed,
    originalBytes: 0,
    bytes: 0,
  };
  for (const report of images) {
    if (report.status === 'prepared') totals.prepared += 1;
    else if (report.status === 'partial') totals.partial += 1;
    else if (report.status === 'failed') totals.failed += 1;
    else if (report.status === 'skipped') totals.skipped += 1;
    totals.compressions += report.compressions;
    totals.compressed += report.compressed;
    totals.cached += report.cached;
    totals.reused += report.reused;
    if (report.status === 'prepared' || report.status === 'partial') {
      totals.originalBytes += report.originalSize;
      totals.bytes += report.size;
    }
  }
  return { manifest, images, totals, stopped: state.stopped };
}
