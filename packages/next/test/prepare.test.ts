import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClient } from '@axiolo/image';

import { BASE_URL, fakeApi, jsonResponse } from '../../image/test/helpers.js';
import type { FakeApiOptions } from '../../image/test/helpers.js';
import { checkFormats, planWidths, prepareImages } from '../src/prepare.js';
import type { PrepareOptions } from '../src/prepare.js';
import type { ImageManifest } from '../src/manifest.js';

import { makeProject, sizedJpeg, sizedPng } from './helpers.js';

vi.mock('../../image/src/sleep.js', () => ({
  sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
}));

let project: Awaited<ReturnType<typeof makeProject>>;

beforeEach(async () => {
  project = await makeProject();
});

afterEach(async () => {
  await project.cleanup();
});

const PAGE = `import Image from '@/components/image';
import hero from '../assets/hero.png';

export default function Page() {
  return <><Image src={hero} alt="" /><Image src="/images/team.jpg" alt="" width={1000} height={500} /></>;
}
`;

async function site(): Promise<void> {
  await project.put('app/page.tsx', PAGE);
  await project.put('public/images/team.jpg', sizedJpeg(2000, 1000, 1));
  await project.put('public/images/unused.png', sizedPng(500, 500, 2));
  await project.put('assets/hero.png', sizedPng(700, 400, 3));
}

/** AVIF copies come out at a quarter of the input and the rest at half, as AVIF usually wins. */
function smaller(input: Uint8Array, fields: Record<string, string>): Uint8Array {
  return input.slice(0, input.length / (fields.output_format === 'avif' ? 4 : 2));
}

function api(options: FakeApiOptions = {}) {
  const fake = fakeApi({ compress: smaller, ...options });
  const client = createClient({
    apiKey: 'key_test',
    baseUrl: BASE_URL,
    fetch: fake.fetch,
  });
  const uploads = () => fake.requests.filter((request) => request.file !== undefined);
  return { ...fake, client, uploads };
}

function prepare(options: Partial<PrepareOptions> = {}) {
  return prepareImages({ root: project.root, ...options });
}

async function manifest(): Promise<ImageManifest> {
  return (await project.readJson('axiolo-images.json')) as ImageManifest;
}

describe('prepareImages', () => {
  it('makes every width in every format for the images the code names', async () => {
    await site();
    const { client, uploads, requests } = api();

    const result = await prepare({ client });

    expect(result.totals).toMatchObject({
      images: 2,
      prepared: 2,
      failed: 0,
      unreferenced: 1,
      // Each image's AVIF copies count 2 and its WebP copies 1
      compressions: 6,
      compressed: 12,
      reused: 0,
    });
    const team = result.images.find((image) => image.file === 'public/images/team.jpg');
    expect(team).toMatchObject({
      status: 'prepared',
      formats: ['avif', 'webp'],
      widths: [384, 640, 1080, 2000],
    });
    // One upload per image, asking for every width in every format
    expect(uploads()).toHaveLength(2);
    const sets = uploads().map((request) => JSON.parse(request.fields.sets ?? ''));
    expect(sets).toContainEqual([
      { format: 'avif', quality: 45, widths: [384, 640, 1080, null] },
      { format: 'webp', quality: 75, widths: [384, 640, 1080, null] },
    ]);
    expect(sets).toContainEqual([
      { format: 'avif', quality: 45, widths: [384, null] },
      { format: 'webp', quality: 75, widths: [384, null] },
    ]);
    // Then each copy downloads from the cache by hash
    const downloads = requests.filter(
      (request) =>
        request.url.pathname === '/api/imagecompress/sync' && request.file === undefined
    );
    expect(downloads).toHaveLength(12);

    const written = await manifest();
    expect(written.formats).toEqual(['avif', 'webp']);
    expect(Object.keys(written.images)).toEqual([
      '/images/team.jpg',
      'hero.png@700x400',
      'team.jpg@2000x1000',
    ]);
    const teamEntry = written.images['/images/team.jpg'];
    expect(teamEntry?.path).toMatch(/^\/_axiolo\/team-[0-9a-f]{12}$/);
    expect(teamEntry?.formats).toEqual({
      avif: [384, 640, 1080, 2000],
      webp: [384, 640, 1080, 2000],
    });
    expect(teamEntry?.opaque).toBe(true);
    expect(written.images['hero.png@700x400']?.opaque).toBeUndefined();

    const files = await project.list('public/_axiolo');
    expect(files).toHaveLength(12);
    const stem = teamEntry?.path.split('/').at(-1) ?? '';
    expect(files).toContain(`${stem}-2000.webp`);
    expect(files).toContain(`${stem}-384.avif`);
  });

  it('uses the copies on disk again without any request', async () => {
    await site();
    await prepare({ client: api().client });
    const second = api();

    const result = await prepare({ client: second.client });

    expect(second.requests).toHaveLength(0);
    expect(result.totals).toMatchObject({
      prepared: 2,
      compressed: 0,
      reused: 12,
      removed: 0,
    });
  });

  it('downloads a deleted copy again from the API cache at no cost', async () => {
    await site();
    const fake = api();
    const first = await prepare({ client: fake.client });
    const stem = first.manifest.images['/images/team.jpg']?.path.split('/').at(-1);
    await project.remove(`public/_axiolo/${stem}-640.avif`);
    fake.requests.length = 0;

    const result = await prepare({ client: fake.client });

    expect(result.totals).toMatchObject({
      prepared: 2,
      compressions: 0,
      compressed: 0,
      cached: 1,
      reused: 11,
    });
    expect(fake.requests.map((request) => request.file)).toEqual([
      undefined,
      undefined,
    ]);
    expect(JSON.parse(fake.requests[0]?.fields.sets ?? '')).toEqual([
      { format: 'avif', quality: 45, widths: [640] },
    ]);
  });

  it('deletes the copies of images the code no longer names', async () => {
    await site();
    await prepare({ client: api().client });
    await project.put(
      'app/page.tsx',
      PAGE.replace("import hero from '../assets/hero.png';\n", '')
    );
    await project.put('public/_axiolo/notes.txt', 'mine');

    const result = await prepare({ client: api().client });

    expect(result.totals.removed).toBe(4);
    expect(Object.keys((await manifest()).images)).not.toContain('hero.png@700x400');
    expect(await project.list('public/_axiolo')).toContain('notes.txt');
  });

  it('prepares every public image with all', async () => {
    await site();
    const result = await prepare({ client: api().client, all: true });

    expect(result.totals).toMatchObject({ images: 3, prepared: 3, unreferenced: 0 });
  });

  it('prefixes keys and copies with the basePath', async () => {
    await site();
    await prepare({ client: api().client, basePath: 'docs/' });

    const written = await manifest();
    expect(written.images['/docs/images/team.jpg']?.path).toMatch(
      /^\/docs\/_axiolo\/team-/
    );
    expect(written.images['/images/team.jpg']).toBeUndefined();
  });

  it('works on one copy for files with the same content', async () => {
    await site();
    await project.put('public/images/team-copy.jpg', sizedJpeg(2000, 1000, 1));
    await project.put('app/about.tsx', '<Image src="/images/team-copy.jpg" />');
    const { client, uploads } = api();

    const result = await prepare({ client });

    expect(uploads()).toHaveLength(2);
    const written = await manifest();
    expect(written.images['/images/team-copy.jpg']).toEqual(
      written.images['/images/team.jpg']
    );
    const copies = result.images.filter((image) =>
      image.file.startsWith('public/images/team')
    );
    expect(copies.map((image) => image.status)).toEqual(['prepared', 'prepared']);
    expect(copies.map((image) => image.compressed).toSorted()).toEqual([0, 8]);
  });

  it('only uses copies on disk without a client', async () => {
    await site();
    await prepare({ client: api().client });
    await project.put('assets/new.png', sizedPng(300, 300, 9));
    await project.put('app/new.tsx', "import next from '../assets/new.png';");

    const result = await prepare();

    expect(result.totals).toMatchObject({ prepared: 2, failed: 1, reused: 12 });
    expect(
      result.images.find((image) => image.file === 'assets/new.png')?.error?.code
    ).toBe('missing_api_key');
    expect(Object.keys((await manifest()).images)).toHaveLength(3);
  });

  it('stops sending after an error every image would hit', async () => {
    await site();
    const { client, uploads } = api({
      compress: () =>
        jsonResponse(429, {
          detail: 'Monthly limit reached.',
          error_code: 'rate_limit_exceeded',
        }),
    });

    const result = await prepare({ client, concurrency: 1 });

    expect(result.stopped).toEqual({
      code: 'monthly_limit_exceeded',
      message: 'Monthly limit reached.',
    });
    expect(result.totals).toMatchObject({ prepared: 0, failed: 2 });
    expect(result.images.map((image) => image.error?.code).toSorted()).toEqual([
      'monthly_limit_exceeded',
      'not_sent',
    ]);
    // The first image's copies were already in flight, the second image's were never sent
    expect(uploads().length).toBeLessThanOrEqual(8);
    expect((await manifest()).images).toEqual({});
  });

  it('leaves out a format that failed and keeps the fallback', async () => {
    await site();
    const { client } = api({
      compress: (input, fields) =>
        fields.output_format === 'avif'
          ? jsonResponse(422, { detail: 'Encoder crashed.' })
          : input.slice(0, input.length / 2),
    });

    const result = await prepare({ client });

    expect(result.totals).toMatchObject({ prepared: 0, partial: 2 });
    expect((await manifest()).images['hero.png@700x400']?.formats).toEqual({
      webp: [384, 700],
    });
  });

  it('leaves out a format whose copies came out larger than the fallback', async () => {
    await site();
    const { client } = api({
      compress: (input, fields) =>
        fields.output_format === 'avif' ? input.slice(0, 200) : input.slice(0, 100),
    });

    const result = await prepare({ client });

    expect(result.totals).toMatchObject({ prepared: 2, partial: 0 });
    const team = result.images.find((image) => image.file === 'public/images/team.jpg');
    expect(team).toMatchObject({ formats: ['webp'], larger: ['avif'] });
    expect((await manifest()).images['/images/team.jpg']?.formats).toEqual({
      webp: [384, 640, 1080, 2000],
    });
    // The AVIF copies stay, so the next run asks for nothing
    expect(await project.list('public/_axiolo')).toHaveLength(12);
    const again = api();
    await prepare({ client: again.client });
    expect(again.requests).toHaveLength(0);
  });

  it('uses the source as the full-size copy when the API cannot make it smaller', async () => {
    const source = sizedJpeg(500, 300, 4);
    await project.put('public/photo.jpg', source);
    await project.put('app/page.tsx', '<Image src="/photo.jpg" />');
    const { client } = api({
      compress: (input, fields) =>
        fields.resize_width === undefined
          ? jsonResponse(
              422,
              { detail: 'Already optimized.' },
              { 'X-Error-Code': 'not_smaller' }
            )
          : input.slice(0, 100),
    });

    const result = await prepare({ client, formats: ['jpeg'] });

    expect(result.totals.prepared).toBe(1);
    const entry = (await manifest()).images['/photo.jpg'];
    const full = await project.read(`public${entry?.path ?? ''}-500.jpg`);
    expect(new Uint8Array(full)).toEqual(source);
  });

  it('skips files it cannot prepare and imported files that look alike', async () => {
    await project.put(
      'app/page.tsx',
      "import a from './a/logo.png'; import b from './b/logo.png'; import c from './fake.jpg';"
    );
    await project.put('app/a/logo.png', sizedPng(400, 400, 5));
    await project.put('app/b/logo.png', sizedPng(400, 400, 6));
    await project.put('app/fake.jpg', 'not an image');

    const result = await prepare({ client: api().client });

    expect(result.totals).toMatchObject({ images: 3, skipped: 3, prepared: 0 });
    expect(result.images.find((image) => image.file === 'app/fake.jpg')?.reason).toBe(
      'not a JPEG, PNG, WebP or AVIF file'
    );
    expect(
      result.images.find((image) => image.file === 'app/a/logo.png')?.reason
    ).toMatch(/same file name and size/);
  });

  it('counts the compressions in a dry run without writing anything', async () => {
    await site();
    const { client, requests } = api();

    const result = await prepare({ client, dryRun: true });

    expect(requests).toHaveLength(0);
    expect(result.totals.compressed).toBe(12);
    expect(result.totals.compressions).toBe(6);
    expect(result.images.every((image) => image.status === 'dry_run')).toBe(true);
    expect(await project.list('.')).not.toContain('axiolo-images.json');
    expect(await project.list('public')).not.toContain('_axiolo');
  });

  it('writes an empty manifest for a site without images', async () => {
    await project.put(
      'app/page.tsx',
      'export default function Page() { return null; }'
    );

    await prepare({ client: api().client });

    expect(await manifest()).toEqual({
      version: 1,
      formats: ['avif', 'webp'],
      images: {},
    });
  });
});

describe('planWidths', () => {
  it.each([
    [2000, [384, 640, 1080, 2000]],
    [4000, [384, 640, 1080, 1920, 4000]],
    [5000, [384, 640, 1080, 1920, 3840, 5000]],
    [700, [384, 700]],
    [300, [300]],
  ])('plans the widths for an image %i pixels wide', (own, expected) => {
    expect(planWidths([384, 640, 1080, 1920, 3840], own)).toEqual(expected);
  });
});

describe('checkFormats', () => {
  it('accepts jpg for jpeg', () => {
    expect(checkFormats(['avif', 'jpg'])).toEqual(['avif', 'jpeg']);
  });

  it.each([
    [['avif'], /must be webp, jpeg, png/],
    [['gif', 'webp'], /Unknown format "gif"/],
    [['webp', 'webp'], /listed twice/],
    [[], /must be webp, jpeg, png/],
  ])('rejects %j', (formats, message) => {
    expect(() => checkFormats(formats)).toThrow(message);
  });
});
