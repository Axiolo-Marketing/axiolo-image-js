import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerOutput } from '@axiolo/image';

import { fakeApi, fakeJpeg, fakePng } from '../../image/test/helpers.js';
import axiolo from '../src/index.js';
import { sharedState } from '../src/shared.js';

vi.mock('../../image/src/sleep.js', () => ({
  sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
}));

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'axiolo-astro-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const logFn = () => vi.fn<(message: string) => void>();

function logger() {
  return { info: logFn(), warn: logFn(), error: logFn(), debug: logFn() };
}

async function setup(options: Parameters<typeof axiolo>[0], command = 'build') {
  const integration = axiolo(options);
  const updateConfig = vi.fn<(config: unknown) => void>();
  const hook = integration.hooks['astro:config:setup'] as unknown as (
    args: unknown
  ) => Promise<void>;
  await hook({
    config: {
      root: pathToFileURL(`${root}/`),
      cacheDir: pathToFileURL(`${root}/node_modules/.astro/`),
    },
    command,
    updateConfig,
    logger: logger(),
  });
  const buildDone = integration.hooks['astro:build:done'] as unknown as (
    args: unknown
  ) => Promise<void>;
  return { integration, updateConfig, buildDone };
}

async function put(path: string, data: Uint8Array | string): Promise<string> {
  const full = join(root, path);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, data);
  return full;
}

describe('astro:config:setup', () => {
  it('sets the image service without putting the API key in the config', async () => {
    const { integration, updateConfig } = await setup({
      apiKey: 'key_secret',
      baseUrl: 'https://api.test',
    });

    expect(integration.name).toBe('@axiolo/astro');
    expect(updateConfig).toHaveBeenCalledWith({
      image: {
        service: {
          entrypoint: '@axiolo/astro/service',
          config: {
            fallback: 'sharp',
            dev: false,
            command: 'build',
            baseUrl: 'https://api.test',
          },
        },
      },
    });
    expect(JSON.stringify(updateConfig.mock.calls)).not.toContain('key_secret');
    expect(sharedState().apiKey).toBe('key_secret');
  });

  it('leaves image.service alone when imageService is false', async () => {
    const { updateConfig } = await setup({ apiKey: 'k', imageService: false });

    expect(updateConfig).not.toHaveBeenCalled();
  });

  it('reads AXIOLO_API_KEY from a .env file', async () => {
    vi.stubEnv('AXIOLO_API_KEY', undefined as unknown as string);
    delete process.env.AXIOLO_API_KEY;
    await put('.env', 'AXIOLO_API_KEY=key_from_dotenv\n');

    await setup({});

    expect(sharedState().apiKey).toBe('key_from_dotenv');
  });
});

describe('astro:build:done', () => {
  it('compresses files the image service did not write, in place', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const { buildDone } = await setup({
      apiKey: 'key_test',
      baseUrl: 'https://api.test',
    });
    const dist = join(root, 'dist');
    await put('dist/index.html', '<html></html>');
    const photo = await put('dist/images/photo.jpg', fakeJpeg(400));
    const logo = await put('dist/logo.png', fakePng(200));
    const serviceOutput = fakePng(300, 9);
    const generated = await put('dist/_astro/hero.abc123.png', serviceOutput);
    registerOutput(serviceOutput);
    const log = logger();

    await buildDone({
      dir: pathToFileURL(`${dist}/`),
      logger: log,
      pages: [],
      assets: new Map(),
    });

    expect((await readFile(photo)).length).toBe(200);
    expect((await readFile(logo)).length).toBe(100);
    expect((await readFile(generated)).length).toBe(300);
    const uploads = api.requests.filter((request) => request.file);
    expect(uploads.map((request) => request.fields.output_format).toSorted()).toEqual([
      'jpeg',
      'png',
    ]);
    expect(uploads.every((request) => request.fields.lossless === 'true')).toBe(true);
    expect(log.info).toHaveBeenCalledWith(
      expect.stringMatching(/^images\/photo\.jpg: 400 B -> 200 B, saved 200 B \(50%\)$/)
    );
    expect(log.info).toHaveBeenLastCalledWith(
      'Saved 300 B across 2 of 3 files, 1 already compressed.'
    );
  });

  it('uses the local cache and manifest on the next build', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const dist = join(root, 'dist');
    const original = fakeJpeg(400);
    await put('dist/photo.jpg', original);
    let { buildDone } = await setup({
      apiKey: 'key_test',
      baseUrl: 'https://api.test',
    });
    await buildDone({ dir: pathToFileURL(`${dist}/`), logger: logger() });
    const requestCount = api.requests.length;

    // A fresh build copies the original again
    await put('dist/photo.jpg', original);
    ({ buildDone } = await setup({ apiKey: 'key_test', baseUrl: 'https://api.test' }));
    await buildDone({ dir: pathToFileURL(`${dist}/`), logger: logger() });

    expect(api.requests).toHaveLength(requestCount);
    expect((await readFile(join(dist, 'photo.jpg'))).length).toBe(200);
  });

  it('includes PDFs when asked', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const { buildDone } = await setup({
      apiKey: 'key_test',
      baseUrl: 'https://api.test',
      pdf: true,
      pdfPreset: 'ebook',
    });
    const dist = join(root, 'dist');
    await put('dist/guide.pdf', `%PDF-1.7 ${'x'.repeat(100)}`);

    await buildDone({ dir: pathToFileURL(`${dist}/`), logger: logger() });

    expect(api.requests[0]?.url.searchParams.get('quality_level')).toBe('3');
  });

  it('warns and skips without an API key', async () => {
    vi.stubEnv('AXIOLO_API_KEY', '');
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const { buildDone } = await setup({});
    const dist = join(root, 'dist');
    await put('dist/photo.jpg', fakeJpeg(400));
    const log = logger();

    await buildDone({ dir: pathToFileURL(`${dist}/`), logger: log });

    expect(api.requests).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('no API key'));
  });

  it('skips the pass after the image service hit a fatal error', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const { buildDone } = await setup({
      apiKey: 'key_test',
      baseUrl: 'https://api.test',
    });
    sharedState().stickyFailure = 'monthly_limit_exceeded';
    await put('dist/photo.jpg', fakeJpeg(400));
    const log = logger();

    await buildDone({ dir: pathToFileURL(`${join(root, 'dist')}/`), logger: log });

    expect(api.requests).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('monthly_limit_exceeded')
    );
  });

  it('does nothing when sweep is false', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const { buildDone } = await setup({ apiKey: 'k', sweep: false });
    await put('dist/photo.jpg', fakeJpeg(400));

    await buildDone({ dir: pathToFileURL(`${join(root, 'dist')}/`), logger: logger() });

    expect(api.requests).toHaveLength(0);
  });
});
