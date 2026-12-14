import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  fakeApi,
  fakeJpeg,
  fakePng,
  jsonResponse,
  stubFetch,
} from '../../image/test/helpers.js';
import { EXIT_FILE_ERRORS, EXIT_OK, EXIT_USAGE, run } from '../src/index.js';
import type { JsonReport } from '../src/index.js';

vi.mock('../../image/src/sleep.js', () => ({
  sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
}));

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'axiolo-cli-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(path: string, data: Uint8Array | string): Promise<void> {
  const full = join(root, path);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, data);
}

async function cli(
  argv: string[],
  fetch?: typeof globalThis.fetch,
  env: Record<string, string> = {}
) {
  let stdout = '';
  let stderr = '';
  const code = await run(argv, {
    cwd: root,
    env: { AXIOLO_API_KEY: 'key_test', AXIOLO_BASE_URL: 'https://api.test', ...env },
    fetch,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

async function site(): Promise<void> {
  await put('out/index.html', '<html></html>');
  await put('out/images/hero.jpg', fakeJpeg(400, 1));
  await put('out/images/logo.png', fakePng(200, 2));
  await put(
    'out/icons/arrow.svg',
    `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(100)}</svg>`
  );
  await put('out/docs/guide.pdf', `%PDF-1.7 ${'x'.repeat(300)}`);
  await put('out/node_modules/pkg/skip.png', fakePng(100, 3));
  await put('out/.well-known/skip.png', fakePng(100, 4));
}

describe('axiolo-optimize', () => {
  it('walks the folder, replaces smaller files and prints one line per change', async () => {
    await site();
    const api = fakeApi();

    const { code, stdout, stderr } = await cli(['out'], api.fetch);

    expect(code).toBe(EXIT_OK);
    expect(stderr).toBe('');
    const lines = stdout.trim().split('\n');
    // Files finish in any order, and the total comes last
    expect(lines.slice(0, -1).toSorted()).toEqual([
      'out/icons/arrow.svg  146 B -> 73 B  -50%',
      'out/images/hero.jpg  400 B -> 200 B  -50%',
      'out/images/logo.png  200 B -> 100 B  -50%',
    ]);
    expect(lines.at(-1)).toBe('Saved 373 B (50%) across 3 of 3 files.');
    expect((await readFile(join(root, 'out/images/hero.jpg'))).length).toBe(200);
    expect((await readFile(join(root, 'out/node_modules/pkg/skip.png'))).length).toBe(
      100
    );
    expect((await readFile(join(root, 'out/.well-known/skip.png'))).length).toBe(100);
    expect((await readFile(join(root, 'out/docs/guide.pdf'))).length).toBe(309);
    const sent = api.requests
      .filter((request) => request.file)
      .map((request) => request.fields.output_format);
    expect(sent.toSorted()).toEqual(['jpeg', 'png', 'svg']);
    expect(api.requests.every((request) => request.fields.lossless === 'true')).toBe(
      true
    );
  });

  it('skips files it already optimized on a rerun', async () => {
    await site();
    const api = fakeApi();
    await cli(['out'], api.fetch);
    const requestCount = api.requests.length;

    const { code, stdout } = await cli(['out', '--json'], api.fetch);

    const report = JSON.parse(stdout) as JsonReport;
    expect(code).toBe(EXIT_OK);
    expect(api.requests).toHaveLength(requestCount);
    expect(report.files.map((file) => file.status)).toEqual([
      'skipped',
      'skipped',
      'skipped',
    ]);
    expect(report.totals.skipped).toBe(3);
  });

  it('prints one JSON document with per-file results and totals', async () => {
    await site();
    const api = fakeApi({
      compress: (input, fields) =>
        fields.output_format === 'png'
          ? jsonResponse(
              422,
              { detail: 'Already small.' },
              { 'X-Error-Code': 'not_smaller' }
            )
          : input.slice(0, input.length / 2),
    });

    const { code, stdout } = await cli(
      ['out', '--json', '--pdf', '--pdf-preset', 'ebook'],
      api.fetch
    );

    expect(code).toBe(EXIT_OK);
    const report = JSON.parse(stdout) as JsonReport;
    expect(report.dryRun).toBe(false);
    expect(report.directories).toEqual(['out']);
    expect(report.files).toEqual([
      expect.objectContaining({
        path: 'out/docs/guide.pdf',
        format: 'pdf',
        status: 'optimized',
      }),
      expect.objectContaining({
        path: 'out/icons/arrow.svg',
        format: 'svg',
        status: 'optimized',
      }),
      {
        path: 'out/images/hero.jpg',
        format: 'jpeg',
        status: 'optimized',
        originalSize: 400,
        size: 200,
        savedBytes: 200,
        savedPercent: 50,
      },
      {
        path: 'out/images/logo.png',
        format: 'png',
        status: 'not_smaller',
        originalSize: 200,
        size: 200,
        savedBytes: 0,
        savedPercent: 0,
      },
    ]);
    expect(report.totals).toMatchObject({
      files: 4,
      optimized: 3,
      notSmaller: 1,
      errors: 0,
    });
    const pdfUpload = api.requests.find(
      (request) => request.url.pathname === '/api/pdfcompress'
    );
    expect(pdfUpload?.url.searchParams.get('quality_level')).toBe('3');
  });

  it('exits 1 when a file fails', async () => {
    await put('out/a.png', fakePng(100));
    const { fetch } = stubFetch(() => jsonResponse(500, { detail: 'Boom' }));

    const { code, stdout, stderr } = await cli(
      ['out', '--concurrency', '1'],
      fetch,
      {}
    );

    expect(code).toBe(EXIT_FILE_ERRORS);
    expect(stderr).toContain('out/a.png  error: The server answered 500: Boom');
    expect(stdout).toContain('1 failed');
  });

  it('lists files without calling the API on --dry-run', async () => {
    await site();
    const api = fakeApi();

    const { code, stdout } = await cli(['out', '--dry-run'], api.fetch, {
      AXIOLO_API_KEY: '',
    });

    expect(code).toBe(EXIT_OK);
    expect(api.requests).toHaveLength(0);
    expect(stdout).toContain('out/images/hero.jpg  400 B');
    expect(stdout).toContain('Dry run: 3 of 3 files would be sent');
    expect((await readFile(join(root, 'out/images/hero.jpg'))).length).toBe(400);
  });

  it('points to the settings page when the API key is missing', async () => {
    await site();

    const { code, stderr } = await cli(['out'], fakeApi().fetch, {
      AXIOLO_API_KEY: '',
    });

    expect(code).toBe(EXIT_USAGE);
    expect(stderr).toContain('No API key');
    expect(stderr).toContain('https://compressor.axiolo.com/settings');
  });

  it('reports a missing API key as JSON with --json', async () => {
    const { code, stdout } = await cli(['--json'], fakeApi().fetch, {
      AXIOLO_API_KEY: '',
    });

    expect(code).toBe(EXIT_USAGE);
    expect(JSON.parse(stdout)).toMatchObject({ error: { code: 'missing_api_key' } });
  });

  it.each([
    [['--nope']],
    [['--concurrency', '0']],
    [['--pdf-preset', 'tiny']],
    [['missing-folder']],
    [['--base-url', 'ftp://example.com']],
  ])('exits 2 on bad usage: %j', async (argv) => {
    await site();

    const { code } = await cli(argv, fakeApi().fetch);

    expect(code).toBe(EXIT_USAGE);
  });

  it('prints help and version', async () => {
    const help = await cli(['--help']);
    const version = await cli(['-v']);

    expect(help.code).toBe(EXIT_OK);
    expect(help.stdout).toContain('Usage: axiolo-optimize');
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('defaults to the current folder and keeps the cache out of the walk', async () => {
    await put('photo.jpg', fakeJpeg(100));
    const api = fakeApi();

    const first = await cli([], api.fetch);
    const second = await cli(['--json'], api.fetch);

    expect(first.code).toBe(EXIT_OK);
    const report = JSON.parse(second.stdout) as JsonReport;
    expect(report.files.map((file) => file.path)).toEqual(['photo.jpg']);
  });
});
