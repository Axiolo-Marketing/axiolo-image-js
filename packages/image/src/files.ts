import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';

import { writeFileAtomic } from './cache.js';
import { isAxioloError } from './errors.js';
import { sha256Hex } from './hash.js';
import type { AxioloClient, PdfPreset } from './types.js';
import { savedPercent } from './bytes.js';

/** File types the in-place passes handle, named after their output format. */
export type FileKind = 'jpeg' | 'png' | 'gif' | 'svg' | 'pdf';

const KINDS_BY_EXTENSION: Readonly<Record<string, FileKind>> = {
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.png': 'png',
  '.gif': 'gif',
  '.svg': 'svg',
  '.pdf': 'pdf',
};

/** The file type for a path, from its extension. Undefined for other files. */
export function fileKind(path: string): FileKind | undefined {
  return KINDS_BY_EXTENSION[extname(path).toLowerCase()];
}

/**
 * Name of the pass a file gets. A file that already went through the same pass is
 * skipped on the next run.
 */
export function passId(kind: FileKind, pdfPreset: PdfPreset = 'prepress'): string {
  return kind === 'pdf' ? `pdf-${pdfPreset}` : 'lossless';
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
}

/**
 * List every file under a folder, depth first, in name order.
 *
 * Skips node_modules, folders whose names start with a dot, symbolic links and the
 * folders in `exclude` (absolute paths).
 */
export async function* walkFiles(
  dir: string,
  options: { exclude?: readonly string[] | undefined } = {}
): AsyncGenerator<string> {
  const exclude = (options.exclude ?? []).map((path) => resolve(path));
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      if (exclude.some((excluded) => isInside(resolve(path), excluded))) continue;
      yield* walkFiles(path, { exclude });
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

/** Options for findFiles. */
export interface FindFilesOptions {
  /** Include PDFs. Defaults to false. */
  pdf?: boolean | undefined;
  /** Absolute folders to leave out, such as a cache folder. */
  exclude?: readonly string[] | undefined;
}

/** Find the JPEG, PNG, GIF and SVG files (and PDFs when asked) under the folders. */
export async function findFiles(
  dirs: readonly string[],
  options: FindFilesOptions = {}
): Promise<string[]> {
  const seen = new Set<string>();
  const files: string[] = [];
  for (const dir of dirs) {
    for await (const path of walkFiles(dir, { exclude: options.exclude })) {
      const kind = fileKind(path);
      if (!kind || (kind === 'pdf' && !options.pdf)) continue;
      const absolute = resolve(path);
      if (seen.has(absolute)) continue;
      seen.add(absolute);
      files.push(path);
    }
  }
  return files;
}

interface ManifestDocument {
  version: 1;
  files: Record<string, string>;
}

/**
 * SHA-256 hashes of files a pass already handled: outputs it wrote, and inputs the
 * server couldn't make smaller. Stored as `manifest.json` in a cache folder.
 */
export class OutputManifest {
  readonly path: string;
  readonly #files: Map<string, string>;
  #changed = false;

  private constructor(path: string, files: Map<string, string>) {
    this.path = path;
    this.#files = files;
  }

  /** Load the manifest from a folder. A missing or unreadable file gives an empty one. */
  static async load(dir: string): Promise<OutputManifest> {
    const path = join(dir, 'manifest.json');
    const files = new Map<string, string>();
    try {
      const document = JSON.parse(
        await readFile(path, 'utf8')
      ) as Partial<ManifestDocument>;
      if (
        document.version === 1 &&
        document.files &&
        typeof document.files === 'object'
      ) {
        for (const [hash, pass] of Object.entries(document.files)) {
          if (typeof pass === 'string') files.set(hash, pass);
        }
      }
    } catch {
      // First run, or a damaged file: start over
    }
    return new OutputManifest(path, files);
  }

  /** Number of hashes stored. */
  get size(): number {
    return this.#files.size;
  }

  /** True when a file with this hash already went through this pass. */
  has(sha256: string, pass: string): boolean {
    return this.#files.get(sha256) === pass;
  }

  /** Record that a file with this hash went through this pass. */
  add(sha256: string, pass: string): void {
    if (this.#files.get(sha256) === pass) return;
    this.#files.set(sha256, pass);
    this.#changed = true;
  }

  /** Write the manifest if anything changed. */
  async save(): Promise<void> {
    if (!this.#changed) return;
    const document: ManifestDocument = {
      version: 1,
      files: Object.fromEntries(this.#files),
    };
    await mkdir(resolve(this.path, '..'), { recursive: true });
    await writeFileAtomic(this.path, `${JSON.stringify(document, null, 2)}\n`);
    this.#changed = false;
  }
}

/**
 * What happened to one file.
 *
 * - `optimized`: replaced with a smaller file.
 * - `not_smaller`: already as small as it gets. Left alone. This is normal.
 * - `skipped`: an earlier pass already handled this exact file.
 * - `dry_run`: would be sent to the API.
 * - `error`: something went wrong. See `error`.
 */
export type FileStatus = 'optimized' | 'not_smaller' | 'skipped' | 'dry_run' | 'error';

/** The result for one file. Sizes are in bytes. */
export interface FileResult {
  path: string;
  kind: FileKind;
  status: FileStatus;
  originalSize: number;
  size: number;
  savedBytes: number;
  error?: { code: string; message: string } | undefined;
}

/** Options for optimizeFile and optimizeFiles. */
export interface OptimizeFileOptions {
  /** Preset for PDFs. Defaults to `prepress`. */
  pdfPreset?: PdfPreset | undefined;
  /** Report what would be sent without calling the API or writing files. */
  dryRun?: boolean | undefined;
  /**
   * Return true to skip a file with this hash, such as one a build step just wrote.
   * Skipped hashes go into the manifest, so later runs skip them too.
   */
  skip?: ((sha256: string, pass: string) => boolean) | undefined;
  /** Skips hashes it knows and records new outputs and not_smaller inputs. */
  manifest?: OutputManifest | undefined;
}

function errorResult(base: FileResult, error: unknown): FileResult {
  const code = isAxioloError(error) ? error.code : 'io';
  const message = error instanceof Error ? error.message : String(error);
  return { ...base, status: 'error', error: { code, message } };
}

/**
 * Run a lossless same-format pass on one file and replace it when the result is smaller.
 *
 * JPEG, PNG, GIF and SVG files keep their format, so file names and references stay
 * valid. PDFs use the preset. API and file errors come back as `status: "error"`
 * instead of being thrown.
 */
export async function optimizeFile(
  client: AxioloClient,
  path: string,
  options: OptimizeFileOptions = {}
): Promise<FileResult> {
  const kind = fileKind(path);
  if (!kind) throw new TypeError(`Not a JPEG, PNG, GIF, SVG or PDF file: ${path}`);
  const pdfPreset = options.pdfPreset ?? 'prepress';
  const pass = passId(kind, pdfPreset);
  const unread: FileResult = {
    path,
    kind,
    status: 'error',
    originalSize: 0,
    size: 0,
    savedBytes: 0,
  };

  let original: Uint8Array;
  try {
    original = await readFile(path);
  } catch (error) {
    return errorResult(unread, error);
  }
  const base: FileResult = {
    ...unread,
    originalSize: original.length,
    size: original.length,
  };
  const hash = sha256Hex(original);
  if (options.skip?.(hash, pass)) {
    options.manifest?.add(hash, pass);
    return { ...base, status: 'skipped' };
  }
  if (options.manifest?.has(hash, pass)) return { ...base, status: 'skipped' };
  if (options.dryRun) return { ...base, status: 'dry_run' };

  let output: Uint8Array;
  try {
    const filename = basename(path);
    output =
      kind === 'pdf'
        ? (await client.compressPdf(original, { preset: pdfPreset, filename })).data
        : (await client.compress(original, { format: kind, lossless: true, filename }))
            .data;
  } catch (error) {
    if (isAxioloError(error) && error.code === 'not_smaller') {
      options.manifest?.add(hash, pass);
      return { ...base, status: 'not_smaller' };
    }
    return errorResult(base, error);
  }

  if (output.length >= original.length) {
    options.manifest?.add(hash, pass);
    return { ...base, status: 'not_smaller' };
  }
  try {
    const { mode } = await stat(path);
    await writeFileAtomic(path, output, mode);
  } catch (error) {
    return errorResult(base, error);
  }
  options.manifest?.add(sha256Hex(output), pass);
  return {
    ...base,
    status: 'optimized',
    size: output.length,
    savedBytes: original.length - output.length,
  };
}

/**
 * Error codes after which optimizeFiles stops sending files: retrying the rest would
 * fail the same way.
 */
export const FATAL_ERROR_CODES: ReadonlySet<string> = new Set([
  'missing_api_key',
  'unauthorized',
  'insufficient_credits',
  'monthly_limit_exceeded',
  'network',
]);

/** Options for optimizeFiles. */
export interface OptimizeFilesOptions extends OptimizeFileOptions {
  /** Files read and processed at once. Defaults to 4. */
  concurrency?: number | undefined;
  /** Called as each file finishes. */
  onResult?: ((result: FileResult) => void) | undefined;
}

async function notSentResult(
  path: string,
  fatal: { code: string }
): Promise<FileResult> {
  const kind = fileKind(path) ?? 'jpeg';
  let size = 0;
  try {
    size = (await stat(path)).size;
  } catch {
    // Size stays 0 for a file that disappeared
  }
  return {
    path,
    kind,
    status: 'error',
    originalSize: size,
    size,
    savedBytes: 0,
    error: {
      code: 'not_sent',
      message: `Not sent after an earlier ${fatal.code} error.`,
    },
  };
}

/**
 * Run optimizeFile over many files. Results come back in the order of `paths`.
 *
 * After an error in FATAL_ERROR_CODES (no key, bad key, no credits, monthly limit, no
 * network), the files not yet sent come back as errors with code `not_sent`.
 */
export async function optimizeFiles(
  client: AxioloClient,
  paths: readonly string[],
  options: OptimizeFilesOptions = {}
): Promise<FileResult[]> {
  const results: FileResult[] = [];
  let next = 0;
  let fatal: { code: string } | undefined;
  const workerCount = Math.max(1, Math.min(options.concurrency ?? 4, paths.length));
  const worker = async (): Promise<void> => {
    while (next < paths.length) {
      const index = next;
      next += 1;
      const path = paths[index];
      if (path === undefined) continue;
      const result = fatal
        ? await notSentResult(path, fatal)
        : await optimizeFile(client, path, options);
      if (!fatal && result.error && FATAL_ERROR_CODES.has(result.error.code)) {
        fatal = { code: result.error.code };
      }
      results[index] = result;
      options.onResult?.(result);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

/** Totals over a list of file results. Sizes are in bytes. */
export interface FileTotals {
  files: number;
  optimized: number;
  notSmaller: number;
  skipped: number;
  dryRun: number;
  errors: number;
  originalBytes: number;
  finalBytes: number;
  savedBytes: number;
  savedPercent: number;
}

/** Add up a list of file results. */
export function summarizeResults(results: readonly FileResult[]): FileTotals {
  const totals: FileTotals = {
    files: results.length,
    optimized: 0,
    notSmaller: 0,
    skipped: 0,
    dryRun: 0,
    errors: 0,
    originalBytes: 0,
    finalBytes: 0,
    savedBytes: 0,
    savedPercent: 0,
  };
  for (const result of results) {
    if (result.status === 'optimized') totals.optimized += 1;
    else if (result.status === 'not_smaller') totals.notSmaller += 1;
    else if (result.status === 'skipped') totals.skipped += 1;
    else if (result.status === 'dry_run') totals.dryRun += 1;
    else totals.errors += 1;
    totals.originalBytes += result.originalSize;
    totals.finalBytes += result.size;
    totals.savedBytes += result.savedBytes;
  }
  totals.savedPercent = savedPercent(totals.originalBytes, totals.finalBytes);
  return totals;
}
