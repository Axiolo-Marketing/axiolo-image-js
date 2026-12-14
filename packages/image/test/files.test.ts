import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClient } from '../src/client.js';
import {
  findFiles,
  optimizeFile,
  optimizeFiles,
  OutputManifest,
  passId,
  summarizeResults,
  walkFiles,
} from '../src/files.js';
import {
  clearRegisteredOutputs,
  isRegisteredOutput,
  registerOutput,
} from '../src/registry.js';
import {
  BASE_URL,
  fakeApi,
  fakeJpeg,
  fakePng,
  jsonResponse,
  sha256,
  stubFetch,
} from './helpers.js';

vi.mock('../src/sleep.js', () => ({
  sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
}));

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'axiolo-files-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(path: string, data: Uint8Array | string): Promise<string> {
  const full = join(root, path);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, data);
  return full;
}

function client(fetch: typeof globalThis.fetch) {
  return createClient({ apiKey: 'key_test', baseUrl: BASE_URL, fetch });
}

describe('walkFiles and findFiles', () => {
  it('walks in name order and skips node_modules, dot folders and symlinks', async () => {
    await put('b.png', fakePng());
    await put('a/photo.JPG', fakeJpeg());
    await put('a/notes.txt', 'hello');
    await put('node_modules/pkg/logo.png', fakePng());
    await put('.cache/skip.png', fakePng());
    await put('docs/guide.pdf', '%PDF-1.7');
    await put('icons/arrow.svg', '<svg/>');
    await symlink(join(root, 'b.png'), join(root, 'link.png'));

    const walked: string[] = [];
    for await (const path of walkFiles(root)) walked.push(relative(root, path));
    const images = (await findFiles([root])).map((path) => relative(root, path));
    const withPdf = (await findFiles([root], { pdf: true })).map((path) =>
      relative(root, path)
    );

    expect(walked).toEqual([
      'a/notes.txt',
      'a/photo.JPG',
      'b.png',
      'docs/guide.pdf',
      'icons/arrow.svg',
    ]);
    expect(images).toEqual(['a/photo.JPG', 'b.png', 'icons/arrow.svg']);
    expect(withPdf).toEqual([
      'a/photo.JPG',
      'b.png',
      'docs/guide.pdf',
      'icons/arrow.svg',
    ]);
  });

  it('leaves out excluded folders and duplicates', async () => {
    await put('out/a.png', fakePng());
    await put('out/cache/b.png', fakePng());

    const files = await findFiles([join(root, 'out'), join(root, 'out')], {
      exclude: [join(root, 'out/cache')],
    });

    expect(files.map((path) => relative(root, path))).toEqual(['out/a.png']);
  });
});

describe('optimizeFile', () => {
  it('runs a lossless same-format pass and replaces a smaller result', async () => {
    const api = fakeApi();
    const path = await put('photo.jpg', fakeJpeg(200));

    const result = await optimizeFile(client(api.fetch), path);

    expect(api.requests.at(-1)?.fields).toMatchObject({
      output_format: 'jpeg',
      lossless: 'true',
    });
    expect(api.requests.at(-1)?.filename).toBe('photo.jpg');
    expect(result).toEqual({
      path,
      kind: 'jpeg',
      status: 'optimized',
      originalSize: 200,
      size: 100,
      savedBytes: 100,
    });
    expect((await readFile(path)).length).toBe(100);
  });

  it('keeps the file when the server says not_smaller', async () => {
    const { fetch } = stubFetch((request) =>
      request.file
        ? jsonResponse(
            422,
            { detail: 'Already small.' },
            { 'X-Error-Code': 'not_smaller' }
          )
        : jsonResponse(404, {})
    );
    const original = fakePng(80);
    const path = await put('icon.png', original);
    const manifest = await OutputManifest.load(join(root, 'cache'));

    const result = await optimizeFile(client(fetch), path, { manifest });

    expect(result.status).toBe('not_smaller');
    expect(new Uint8Array(await readFile(path))).toEqual(original);
    expect(manifest.has(sha256(original), 'lossless')).toBe(true);
  });

  it('keeps the file when the result is not smaller', async () => {
    const api = fakeApi({ compress: (input) => new Uint8Array(input.length + 5) });
    const path = await put('icon.gif', 'GIF89a.....');

    const result = await optimizeFile(client(api.fetch), path);

    expect(result.status).toBe('not_smaller');
    expect(await readFile(path, 'utf8')).toBe('GIF89a.....');
  });

  it('skips files the manifest or the skip callback knows', async () => {
    const api = fakeApi();
    const data = fakeJpeg(100);
    const path = await put('a.jpg', data);
    const manifest = await OutputManifest.load(join(root, 'cache'));
    manifest.add(sha256(data), 'lossless');

    expect((await optimizeFile(client(api.fetch), path, { manifest })).status).toBe(
      'skipped'
    );
    expect(
      (await optimizeFile(client(api.fetch), path, { skip: () => true })).status
    ).toBe('skipped');
    expect(api.requests).toHaveLength(0);
  });

  it('records hashes the skip callback skips', async () => {
    const data = fakeJpeg(100);
    const path = await put('a.jpg', data);
    const manifest = await OutputManifest.load(join(root, 'cache'));

    await optimizeFile(client(fakeApi().fetch), path, { manifest, skip: () => true });

    expect(manifest.has(sha256(data), 'lossless')).toBe(true);
  });

  it('does not call the API on a dry run', async () => {
    const api = fakeApi();
    const path = await put('a.png', fakePng(90));

    const result = await optimizeFile(client(api.fetch), path, { dryRun: true });

    expect(result).toMatchObject({ status: 'dry_run', originalSize: 90, size: 90 });
    expect(api.requests).toHaveLength(0);
  });

  it('sends PDFs to the PDF endpoint with the preset', async () => {
    const api = fakeApi();
    const path = await put('guide.pdf', `%PDF-1.7 ${'x'.repeat(100)}`);
    const manifest = await OutputManifest.load(join(root, 'cache'));

    const result = await optimizeFile(client(api.fetch), path, {
      pdfPreset: 'screen',
      manifest,
    });

    expect(api.requests[0]?.url.searchParams.get('quality_level')).toBe('4');
    expect(result.status).toBe('optimized');
    expect(manifest.has(sha256(await readFile(path)), passId('pdf', 'screen'))).toBe(
      true
    );
    expect(manifest.has(sha256(await readFile(path)), passId('pdf', 'ebook'))).toBe(
      false
    );
  });

  it('reports errors without throwing', async () => {
    const { fetch } = stubFetch(() =>
      jsonResponse(415, { detail: 'Unsupported file format.' })
    );
    const path = await put('fake.svg', 'not an svg');

    const result = await optimizeFile(client(fetch), path);

    expect(result.status).toBe('error');
    expect(result.error).toEqual({
      code: 'invalid_request',
      message: 'Unsupported file format.',
    });
  });

  it('reports a missing file as an error', async () => {
    const result = await optimizeFile(client(fakeApi().fetch), join(root, 'gone.png'));

    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('io');
  });
});

describe('optimizeFiles', () => {
  it('returns results in input order and records outputs in the manifest', async () => {
    const api = fakeApi();
    const paths = [
      await put('1.jpg', fakeJpeg(100, 1)),
      await put('2.png', fakePng(60, 2)),
      await put('3.jpg', fakeJpeg(40, 3)),
    ];
    const manifest = await OutputManifest.load(join(root, 'cache'));
    const seen: string[] = [];

    const results = await optimizeFiles(client(api.fetch), paths, {
      manifest,
      concurrency: 2,
      onResult: (result) => seen.push(result.path),
    });

    expect(results.map((result) => result.path)).toEqual(paths);
    expect(seen.toSorted()).toEqual([...paths].toSorted());
    expect(summarizeResults(results)).toEqual({
      files: 3,
      optimized: 3,
      notSmaller: 0,
      skipped: 0,
      dryRun: 0,
      errors: 0,
      originalBytes: 200,
      finalBytes: 100,
      savedBytes: 100,
      savedPercent: 50,
    });

    await manifest.save();
    const reloaded = await OutputManifest.load(join(root, 'cache'));
    expect(reloaded.size).toBe(3);
    const again = await optimizeFiles(client(api.fetch), paths, { manifest: reloaded });
    expect(again.map((result) => result.status)).toEqual([
      'skipped',
      'skipped',
      'skipped',
    ]);
  });

  it('stops sending after a fatal error', async () => {
    const { fetch, requests } = stubFetch(() =>
      jsonResponse(429, {
        detail: 'Monthly limit reached.',
        error_code: 'monthly_limit_exceeded',
      })
    );
    const paths = [
      await put('1.jpg', fakeJpeg(10, 1)),
      await put('2.jpg', fakeJpeg(20, 2)),
      await put('3.jpg', fakeJpeg(30, 3)),
    ];

    const results = await optimizeFiles(client(fetch), paths, { concurrency: 1 });

    expect(results.map((result) => result.error?.code)).toEqual([
      'monthly_limit_exceeded',
      'not_sent',
      'not_sent',
    ]);
    expect(results[2]?.originalSize).toBe(30);
    expect(requests).toHaveLength(1);
  });
});

describe('output registry', () => {
  it('remembers outputs across module copies through globalThis', () => {
    clearRegisteredOutputs();
    const hash = registerOutput(new Uint8Array([1, 2, 3]));

    expect(isRegisteredOutput(hash)).toBe(true);
    const store = globalThis as unknown as Record<symbol, Set<string>>;
    expect(store[Symbol.for('@axiolo/image.outputs')]?.has(hash)).toBe(true);

    clearRegisteredOutputs();
    expect(isRegisteredOutput(hash)).toBe(false);
  });
});

describe('OutputManifest', () => {
  it('starts empty when the file is damaged', async () => {
    await put('cache/manifest.json', '{ not json');

    const manifest = await OutputManifest.load(join(root, 'cache'));

    expect(manifest.size).toBe(0);
  });
});
