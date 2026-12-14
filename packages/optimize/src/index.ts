/**
 * Compress the images and PDFs in build folders with the Axiolo API, in place.
 *
 * The `axiolo-optimize` command calls run(). It's exported for scripts and tests.
 *
 * @module
 */
import { stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  createClient,
  DEFAULT_BASE_URL,
  findFiles,
  formatBytes,
  optimizeFiles,
  OutputManifest,
  PDF_PRESETS,
  savedPercent,
  SETTINGS_URL,
  summarizeResults,
  VERSION,
} from '@axiolo/image';
import type { FileResult, FileTotals, PdfPreset } from '@axiolo/image';

/** Exit codes: 0 done (not_smaller files included), 1 a file failed, 2 bad usage. */
export const EXIT_OK = 0;
export const EXIT_FILE_ERRORS = 1;
export const EXIT_USAGE = 2;

/** Where run() writes and what it reads. Defaults to the real process. */
export interface RunEnvironment {
  stdout?: ((text: string) => void) | undefined;
  stderr?: ((text: string) => void) | undefined;
  env?: Record<string, string | undefined> | undefined;
  cwd?: string | undefined;
  /** fetch for the API client. Tests pass a stub. */
  fetch?: typeof globalThis.fetch | undefined;
}

/** One file in the --json report. */
export interface JsonFileReport {
  path: string;
  format: string;
  status: FileResult['status'];
  originalSize: number;
  size: number;
  savedBytes: number;
  savedPercent: number;
  error?: { code: string; message: string } | undefined;
}

/** The --json report. */
export interface JsonReport {
  version: string;
  dryRun: boolean;
  directories: string[];
  files: JsonFileReport[];
  totals: FileTotals;
}

const DEFAULT_CACHE_DIR = 'node_modules/.cache/axiolo-optimize';

export const HELP = `Usage: axiolo-optimize [options] [dirs...]

Compress the JPEG, PNG, GIF and SVG files in each folder (default: the current
folder) with the Axiolo API. Each file keeps its format and name, and is replaced
only when the result is smaller. Folders named node_modules or starting with a dot
are skipped.

Options:
  --api-key <key>        API key (default: AXIOLO_API_KEY)
  --base-url <url>       API origin (default: AXIOLO_BASE_URL or ${DEFAULT_BASE_URL})
  --concurrency <n>      Files in flight at once (default: 4)
  --pdf                  Include PDF files
  --pdf-preset <name>    PDF preset: ${Object.keys(PDF_PRESETS).join(', ')} (default: prepress). Implies --pdf
  --dry-run              List the files that would be sent, without calling the API
  --json                 Print one JSON report on stdout
  --cache-dir <dir>      Cache folder (default: ${DEFAULT_CACHE_DIR})
  -h, --help             Show this help
  -v, --version          Show the version

Exit codes: 0 done, 1 a file failed, 2 bad usage or no API key.
Create an API key at ${SETTINGS_URL}.
`;

class UsageError extends Error {
  readonly code: string;

  constructor(message: string, code = 'usage') {
    super(message);
    this.code = code;
  }
}

interface ParsedArgs {
  dirs: string[];
  apiKey: string | undefined;
  baseUrl: string | undefined;
  concurrency: number;
  pdf: boolean;
  pdfPreset: PdfPreset;
  dryRun: boolean;
  json: boolean;
  cacheDir: string;
  help: boolean;
  version: boolean;
}

function parseCliArgs(argv: readonly string[]): ParsedArgs {
  let parsed: ReturnType<typeof parseCommandLine>;
  try {
    parsed = parseCommandLine(argv);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;

  let concurrency = 4;
  if (values.concurrency !== undefined) {
    concurrency = Number(values.concurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
      throw new UsageError(
        `--concurrency must be a whole number from 1 to 64, got "${values.concurrency}".`
      );
    }
  }
  const preset = values['pdf-preset'];
  if (preset !== undefined && !(preset in PDF_PRESETS)) {
    throw new UsageError(
      `--pdf-preset must be one of ${Object.keys(PDF_PRESETS).join(', ')}, got "${preset}".`
    );
  }
  return {
    dirs: positionals.length > 0 ? positionals : ['.'],
    apiKey: values['api-key'],
    baseUrl: values['base-url'],
    concurrency,
    pdf: values.pdf === true || preset !== undefined,
    pdfPreset: (preset ?? 'prepress') as PdfPreset,
    dryRun: values['dry-run'] === true,
    json: values.json === true,
    cacheDir: values['cache-dir'] ?? DEFAULT_CACHE_DIR,
    help: values.help === true,
    version: values.version === true,
  };
}

function parseCommandLine(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      'api-key': { type: 'string' },
      'base-url': { type: 'string' },
      concurrency: { type: 'string' },
      pdf: { type: 'boolean' },
      'pdf-preset': { type: 'string' },
      'dry-run': { type: 'boolean' },
      json: { type: 'boolean' },
      'cache-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
}

function fileReport(cwd: string, result: FileResult): JsonFileReport {
  const report: JsonFileReport = {
    path: relative(cwd, result.path) || result.path,
    format: result.kind,
    status: result.status,
    originalSize: result.originalSize,
    size: result.size,
    savedBytes: result.savedBytes,
    savedPercent: savedPercent(result.originalSize, result.size),
  };
  if (result.error) report.error = result.error;
  return report;
}

function humanLine(cwd: string, result: FileResult): string | undefined {
  const path = relative(cwd, result.path) || result.path;
  if (result.status === 'optimized') {
    return `${path}  ${formatBytes(result.originalSize)} -> ${formatBytes(result.size)}  -${savedPercent(result.originalSize, result.size)}%`;
  }
  if (result.status === 'dry_run')
    return `${path}  ${formatBytes(result.originalSize)}`;
  return undefined;
}

function humanSummary(totals: FileTotals, dryRun: boolean, notSent: number): string {
  if (dryRun) {
    const skipped =
      totals.skipped > 0 ? ` ${totals.skipped} skipped as already optimized.` : '';
    return `Dry run: ${totals.dryRun} of ${totals.files} files would be sent (${formatBytes(totals.originalBytes)}).${skipped}`;
  }
  const lines = [
    `Saved ${formatBytes(totals.savedBytes)} (${totals.savedPercent}%) across ${totals.optimized} of ${totals.files} files.`,
  ];
  const details: string[] = [];
  if (totals.notSmaller > 0)
    details.push(`${totals.notSmaller} already as small as they get`);
  if (totals.skipped > 0)
    details.push(`${totals.skipped} skipped as already optimized`);
  if (totals.errors - notSent > 0) details.push(`${totals.errors - notSent} failed`);
  if (notSent > 0) details.push(`${notSent} not sent after an earlier error`);
  if (details.length > 0) lines.push(`${details.join(', ')}.`);
  return lines.join(' ');
}

async function checkDirectories(
  cwd: string,
  dirs: readonly string[]
): Promise<string[]> {
  const resolved: string[] = [];
  for (const dir of dirs) {
    const path = resolve(cwd, dir);
    let isDirectory = false;
    try {
      isDirectory = (await stat(path)).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) throw new UsageError(`Not a folder: ${dir}`);
    resolved.push(path);
  }
  return resolved;
}

/**
 * Run the command line tool and return its exit code.
 *
 * @param argv Arguments after the command name.
 */
export async function run(
  argv: readonly string[],
  environment: RunEnvironment = {}
): Promise<number> {
  const stdout = environment.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = environment.stderr ?? ((text: string) => process.stderr.write(text));
  const env = environment.env ?? process.env;
  const cwd = environment.cwd ?? process.cwd();
  const wantsJson = argv.includes('--json');

  const fail = (code: string, message: string, exitCode: number): number => {
    if (wantsJson)
      stdout(
        `${JSON.stringify({ version: VERSION, error: { code, message } }, null, 2)}\n`
      );
    else stderr(`axiolo-optimize: ${message}\n`);
    return exitCode;
  };

  let args: ParsedArgs;
  let dirs: string[];
  try {
    args = parseCliArgs(argv);
    if (args.help) {
      stdout(HELP);
      return EXIT_OK;
    }
    if (args.version) {
      stdout(`${VERSION}\n`);
      return EXIT_OK;
    }
    dirs = await checkDirectories(cwd, args.dirs);
  } catch (error) {
    if (error instanceof UsageError) {
      return fail(
        error.code,
        `${error.message}\nRun axiolo-optimize --help for usage.`,
        EXIT_USAGE
      );
    }
    throw error;
  }

  const apiKey = (args.apiKey ?? env.AXIOLO_API_KEY)?.trim();
  if (!apiKey && !args.dryRun) {
    return fail(
      'missing_api_key',
      `No API key. Set AXIOLO_API_KEY or pass --api-key. Create a key at ${SETTINGS_URL}`,
      EXIT_USAGE
    );
  }

  const cacheDir = resolve(cwd, args.cacheDir);
  let client: ReturnType<typeof createClient>;
  try {
    client = createClient({
      apiKey: apiKey ?? '',
      baseUrl: args.baseUrl ?? (env.AXIOLO_BASE_URL || DEFAULT_BASE_URL),
      concurrency: args.concurrency,
      cacheDir: join(cacheDir, 'results'),
      fetch: environment.fetch,
    });
  } catch (error) {
    return fail(
      'usage',
      error instanceof Error ? error.message : String(error),
      EXIT_USAGE
    );
  }

  const files = await findFiles(dirs, { pdf: args.pdf, exclude: [cacheDir] });
  const manifest = await OutputManifest.load(cacheDir);
  const results = await optimizeFiles(client, files, {
    concurrency: args.concurrency,
    pdfPreset: args.pdfPreset,
    dryRun: args.dryRun,
    manifest,
    onResult: (result) => {
      if (args.json) return;
      const line = humanLine(cwd, result);
      if (line) stdout(`${line}\n`);
      if (result.status === 'error' && result.error?.code !== 'not_sent') {
        stderr(
          `${relative(cwd, result.path) || result.path}  error: ${result.error?.message ?? 'failed'}\n`
        );
      }
    },
  });
  if (!args.dryRun) {
    try {
      await manifest.save();
    } catch (error) {
      stderr(
        `axiolo-optimize: couldn't save ${manifest.path}: ${error instanceof Error ? error.message : String(error)}\n`
      );
    }
  }

  const totals = summarizeResults(results);
  if (args.json) {
    const report: JsonReport = {
      version: VERSION,
      dryRun: args.dryRun,
      directories: dirs.map((dir) => relative(cwd, dir) || '.'),
      files: results.map((result) => fileReport(cwd, result)),
      totals,
    };
    stdout(`${JSON.stringify(report, null, 2)}\n`);
  } else if (files.length === 0) {
    stdout(`No ${args.pdf ? 'images or PDFs' : 'images'} found.\n`);
  } else {
    const notSent = results.filter(
      (result) => result.error?.code === 'not_sent'
    ).length;
    stdout(`${humanSummary(totals, args.dryRun, notSent)}\n`);
  }
  return totals.errors > 0 ? EXIT_FILE_ERRORS : EXIT_OK;
}
