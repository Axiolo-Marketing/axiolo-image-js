/**
 * The `axiolo-next` command. cli.ts calls run(), which is exported for tests.
 *
 * @module
 */
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  createClient,
  DEFAULT_BASE_URL,
  formatBytes,
  savedPercent,
  SETTINGS_URL,
  VERSION,
} from '@axiolo/image';
import type { AxioloClient } from '@axiolo/image';

import {
  checkFormats,
  DEFAULT_FORMATS,
  DEFAULT_MANIFEST,
  DEFAULT_QUALITY,
  DEFAULT_WIDTHS,
  defaultAvifQuality,
  OUTPUT_FOLDER,
  prepareImages,
} from './prepare.js';
import type { ImageReport, PrepareResult } from './prepare.js';
import type { VariantFormat } from './manifest.js';

/** Exit codes: 0 done, 1 an image wasn't prepared with --strict, 2 bad usage. */
export const EXIT_OK = 0;
export const EXIT_NOT_PREPARED = 1;
export const EXIT_USAGE = 2;

const DEFAULT_CACHE_DIR = '.next/cache/axiolo';

export const HELP = `Usage: axiolo-next [options]

Make compressed, resized copies of the images your Next.js site uses, before
next build. Run it in your project folder, for example in package.json:

  "build": "axiolo-next && next build"

It writes the copies to public/${OUTPUT_FOLDER} and the list of them to ${DEFAULT_MANIFEST},
which the Image component from @axiolo/next reads. Images it can't prepare keep
loading through next/image, so a failed request never breaks your build. Without an
API key it uses the copies from earlier runs and makes no new ones.

Options:
  --api-key <key>        API key (default: AXIOLO_API_KEY)
  --base-url <url>       API origin (default: AXIOLO_BASE_URL or ${DEFAULT_BASE_URL})
  --widths <list>        Widths to make, capped at each image's own width
                         (default: ${DEFAULT_WIDTHS.join(',')})
  --formats <list>       Formats from smallest files to widest support (default:
                         ${DEFAULT_FORMATS.join(',')}). The last one is what every browser can show, so
                         it must be webp, jpeg or png
  --quality <n>          0 to 100 (default: ${DEFAULT_QUALITY}, like next/image)
  --avif-quality <n>     0 to 100 for AVIF (default: ${defaultAvifQuality(DEFAULT_QUALITY)}, or --quality minus 30,
                         which looks about the same as the other formats)
  --public <dir>         Folder Next.js serves at the site root (default: public)
  --base-path <path>     The basePath from your next.config, if you set one
  --manifest <file>      Manifest to write (default: ${DEFAULT_MANIFEST})
  --all                  Prepare every image in the public folder, not only the
                         ones your code mentions
  --concurrency <n>      Requests in flight at once (default: 4)
  --cache-dir <dir>      Cache folder (default: ${DEFAULT_CACHE_DIR})
  --strict               Exit with 1 when an image couldn't be prepared
  --dry-run              Count the compressions a run would use, without
                         calling the API or writing files
  --json                 Print one JSON report on stdout
  -h, --help             Show this help
  -v, --version          Show the version

Each copy the API makes counts as one compression. Copies it already made for your
account come from its cache for free. Create an API key at ${SETTINGS_URL}.
`;

/** Where run() writes and what it reads. Defaults to the real process. */
export interface RunEnvironment {
  stdout?: ((text: string) => void) | undefined;
  stderr?: ((text: string) => void) | undefined;
  env?: Record<string, string | undefined> | undefined;
  cwd?: string | undefined;
  /** fetch for the API client. Tests pass a stub. */
  fetch?: typeof globalThis.fetch | undefined;
}

class UsageError extends Error {}

interface ParsedArgs {
  apiKey: string | undefined;
  baseUrl: string | undefined;
  widths: number[];
  formats: VariantFormat[];
  quality: number;
  avifQuality: number | undefined;
  publicDir: string;
  basePath: string | undefined;
  manifest: string;
  all: boolean;
  concurrency: number;
  cacheDir: string;
  strict: boolean;
  dryRun: boolean;
  json: boolean;
  help: boolean;
  version: boolean;
}

function wholeNumber(name: string, value: string, min: number, max: number): number {
  const number = Number(value);
  if (!/^\d+$/.test(value.trim()) || number < min || number > max) {
    throw new UsageError(
      `--${name} must be a whole number from ${min} to ${max}, got "${value}".`
    );
  }
  return number;
}

/** Split a comma-separated option into its non-empty items. */
function list(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function parseCliArgs(argv: readonly string[]): ParsedArgs {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        'api-key': { type: 'string' },
        'base-url': { type: 'string' },
        widths: { type: 'string' },
        formats: { type: 'string' },
        quality: { type: 'string' },
        'avif-quality': { type: 'string' },
        public: { type: 'string' },
        'base-path': { type: 'string' },
        manifest: { type: 'string' },
        all: { type: 'boolean' },
        concurrency: { type: 'string' },
        'cache-dir': { type: 'string' },
        strict: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }

  const widths =
    values.widths === undefined
      ? [...DEFAULT_WIDTHS]
      : list(values.widths).map((width) => wholeNumber('widths', width, 16, 8192));
  if (widths.length === 0) throw new UsageError('--widths needs at least one width.');
  let formats: VariantFormat[];
  try {
    formats = checkFormats(
      values.formats === undefined
        ? DEFAULT_FORMATS
        : list(values.formats.toLowerCase())
    );
  } catch (error) {
    throw new UsageError(
      `--formats: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return {
    apiKey: values['api-key'],
    baseUrl: values['base-url'],
    widths,
    formats,
    quality:
      values.quality === undefined
        ? DEFAULT_QUALITY
        : wholeNumber('quality', values.quality, 0, 100),
    avifQuality:
      values['avif-quality'] === undefined
        ? undefined
        : wholeNumber('avif-quality', values['avif-quality'], 0, 100),
    publicDir: values.public ?? 'public',
    basePath: values['base-path'],
    manifest: values.manifest ?? DEFAULT_MANIFEST,
    all: values.all === true,
    concurrency:
      values.concurrency === undefined
        ? 4
        : wholeNumber('concurrency', values.concurrency, 1, 64),
    cacheDir: values['cache-dir'] ?? DEFAULT_CACHE_DIR,
    strict: values.strict === true,
    dryRun: values['dry-run'] === true,
    json: values.json === true,
    help: values.help === true,
    version: values.version === true,
  };
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function humanLine(report: ImageReport): string {
  if (report.status === 'skipped')
    return `${report.file}  skipped: ${report.reason ?? ''}`;
  if (report.status === 'failed') {
    return `${report.file}  not prepared, next/image serves it: ${report.error?.message ?? 'failed'}`;
  }
  const copies = `${plural(report.widths.length, 'width')} in ${report.formats.join(', ')}`;
  if (report.status === 'dry_run') {
    return `${report.file}  ${copies}, ${plural(report.compressions, 'compression')}`;
  }
  let note =
    report.status === 'partial'
      ? ` (${report.error?.message ?? 'some formats failed'})`
      : '';
  if (report.larger) {
    note += ` (${report.larger.join(', ')} came out larger, so browsers get ${report.formats.join(', ')})`;
  }
  return `${report.file}  ${copies}  ${formatBytes(report.originalSize)} -> ${formatBytes(report.size)}${note}`;
}

function humanSummary(
  result: PrepareResult,
  dryRun: boolean,
  hasKey: boolean
): string[] {
  const { totals } = result;
  const lines: string[] = [];
  if (dryRun) {
    lines.push(
      `Dry run: preparing ${plural(totals.images, 'image')} would use up to ${plural(totals.compressions, 'compression')}. Copies the API already made for your account come from its cache for free.`
    );
  } else {
    const ready = totals.prepared + totals.partial;
    let line = `Prepared ${ready} of ${plural(totals.images, 'image')}.`;
    if (ready > 0) {
      line += ` The largest copies are ${savedPercent(totals.originalBytes, totals.bytes)}% smaller than the originals.`;
    }
    lines.push(line);
    const used = [
      totals.compressions > 0 || totals.compressed > 0
        ? `${plural(totals.compressions, 'compression')} used for ${plural(totals.compressed, 'new copy', 'new copies')}`
        : 'No compressions used',
    ];
    if (totals.cached > 0) used.push(`${totals.cached} from the cache at no cost`);
    if (totals.reused > 0) used.push(`${totals.reused} reused from earlier runs`);
    if (totals.removed > 0)
      used.push(`${plural(totals.removed, 'old copy', 'old copies')} deleted`);
    lines.push(`${used.join(', ')}.`);
    if (totals.failed > 0) {
      const rest =
        totals.failed === 1
          ? "the image that wasn't prepared"
          : `the ${totals.failed} images that weren't prepared`;
      lines.push(`next/image keeps serving ${rest}.`);
    }
  }
  if (totals.unreferenced > 0) {
    lines.push(
      `Left out ${plural(totals.unreferenced, 'image')} in the public folder that your code doesn't name. Pass --all to prepare every image there.`
    );
  }
  if (result.stopped) lines.push(`Stopped sending images: ${result.stopped.message}`);
  if (!hasKey && !dryRun && totals.failed > 0) {
    lines.push(
      `Set AXIOLO_API_KEY to prepare the rest. Create a key at ${SETTINGS_URL}`
    );
  }
  return lines;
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

  const fail = (code: string, message: string): number => {
    if (wantsJson) {
      stdout(
        `${JSON.stringify({ version: VERSION, error: { code, message } }, null, 2)}\n`
      );
    } else {
      stderr(`axiolo-next: ${message}\nRun axiolo-next --help for usage.\n`);
    }
    return EXIT_USAGE;
  };

  let args: ParsedArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) return fail('usage', error.message);
    throw error;
  }
  if (args.help) {
    stdout(HELP);
    return EXIT_OK;
  }
  if (args.version) {
    stdout(`${VERSION}\n`);
    return EXIT_OK;
  }
  const packageFile = await stat(join(cwd, 'package.json')).catch(() => undefined);
  if (!packageFile?.isFile()) {
    return fail(
      'usage',
      `No package.json in ${cwd}. Run axiolo-next in your Next.js project folder.`
    );
  }

  const apiKey = (args.apiKey ?? env.AXIOLO_API_KEY)?.trim();
  let client: AxioloClient | undefined;
  if (apiKey && !args.dryRun) {
    try {
      client = createClient({
        apiKey,
        baseUrl: args.baseUrl ?? (env.AXIOLO_BASE_URL || DEFAULT_BASE_URL),
        concurrency: args.concurrency,
        cacheDir: join(resolve(cwd, args.cacheDir), 'results'),
        fetch: environment.fetch,
      });
    } catch (error) {
      return fail('usage', error instanceof Error ? error.message : String(error));
    }
  } else if (!apiKey && !args.dryRun && !args.json) {
    stderr(
      'axiolo-next: No API key, so only copies from earlier runs are used. Set AXIOLO_API_KEY to make new ones.\n'
    );
  }

  const result = await prepareImages({
    root: cwd,
    client,
    publicDir: args.publicDir,
    manifestPath: args.manifest,
    widths: args.widths,
    formats: args.formats,
    quality: args.quality,
    avifQuality: args.avifQuality,
    basePath: args.basePath,
    all: args.all,
    concurrency: args.concurrency,
    dryRun: args.dryRun,
    onImage: (report) => {
      if (!args.json) stdout(`${humanLine(report)}\n`);
    },
  });

  if (args.json) {
    const { manifest: _manifest, ...report } = result;
    stdout(
      `${JSON.stringify({ version: VERSION, dryRun: args.dryRun, ...report }, null, 2)}\n`
    );
  } else {
    for (const line of humanSummary(result, args.dryRun, client !== undefined))
      stdout(`${line}\n`);
  }
  const incomplete = result.totals.failed + result.totals.partial > 0;
  return args.strict && incomplete ? EXIT_NOT_PREPARED : EXIT_OK;
}
