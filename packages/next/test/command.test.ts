import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeApi, jsonResponse } from '../../image/test/helpers.js';
import { EXIT_NOT_PREPARED, EXIT_OK, EXIT_USAGE, run } from '../src/command.js';

import { makeProject, sizedJpeg } from './helpers.js';

/** The fake API with AVIF copies smaller than WebP ones, as they usually are. */
function api() {
  return fakeApi({
    compress: (input, fields) =>
      input.slice(0, input.length / (fields.output_format === 'avif' ? 4 : 2)),
  });
}

vi.mock('../../image/src/sleep.js', () => ({
  sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
}));

let project: Awaited<ReturnType<typeof makeProject>>;

beforeEach(async () => {
  project = await makeProject();
  await project.put(
    'app/page.tsx',
    '<Image src="/images/team.jpg" width={1000} height={500} alt="" />'
  );
  await project.put('public/images/team.jpg', sizedJpeg(1000, 500, 1));
  await project.put('public/images/unused.jpg', sizedJpeg(800, 600, 2));
});

afterEach(async () => {
  await project.cleanup();
});

async function cli(
  argv: string[],
  fetch?: typeof globalThis.fetch,
  env: Record<string, string> = {}
) {
  let stdout = '';
  let stderr = '';
  const code = await run(argv, {
    cwd: project.root,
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

describe('axiolo-next', () => {
  it('prepares the images and sums up the run', async () => {
    const { code, stdout } = await cli([], api().fetch);

    expect(code).toBe(EXIT_OK);
    expect(stdout).toContain('public/images/team.jpg  3 widths in avif, webp');
    expect(stdout).toContain(
      'Prepared 1 of 1 image. The largest copies are 50% smaller than the originals.'
    );
    // AVIF counts 2 and WebP 1, for one image
    expect(stdout).toContain('3 compressions used for 6 new copies.');
    expect(stdout).toContain(
      "Left out 1 image in the public folder that your code doesn't name."
    );
  });

  it('says when a run used no compressions', async () => {
    const fake = api();
    await cli([], fake.fetch);

    const { stdout } = await cli([], fake.fetch);

    expect(stdout).toContain('No compressions used, 6 reused from earlier runs.');
  });

  it('passes the options on', async () => {
    const fake = fakeApi();
    const { code } = await cli(
      [
        '--widths',
        '500',
        '--formats',
        'jpg',
        '--quality',
        '60',
        '--all',
        '--manifest',
        'lib/images.json',
      ],
      fake.fetch
    );

    expect(code).toBe(EXIT_OK);
    const uploads = fake.requests.filter((request) => request.file !== undefined);
    expect(uploads).toHaveLength(2);
    for (const request of uploads) {
      expect(JSON.parse(request.fields.sets ?? '')).toEqual([
        { format: 'jpeg', quality: 60, widths: [500, null] },
      ]);
    }
    expect(
      Object.keys(
        ((await project.readJson('lib/images.json')) as { images: object }).images
      )
    ).toContain('/images/unused.jpg');
  });

  it('takes a separate AVIF quality', async () => {
    const fake = api();

    await cli(['--quality', '80', '--avif-quality', '60'], fake.fetch);

    const sent = fake.requests.filter((request) => request.file !== undefined);
    const sets = sent.flatMap(
      (request) =>
        JSON.parse(request.fields.sets ?? '[]') as Array<{
          format: string;
          quality: number;
        }>
    );
    expect(new Set(sets.map((set) => `${set.format} ${set.quality}`))).toEqual(
      new Set(['avif 60', 'webp 80'])
    );
  });

  it('prints a JSON report', async () => {
    const { stdout } = await cli(['--json'], api().fetch);

    const report = JSON.parse(stdout) as {
      dryRun: boolean;
      totals: { prepared: number };
      manifest?: unknown;
    };
    expect(report.dryRun).toBe(false);
    expect(report.totals.prepared).toBe(1);
    expect(report.manifest).toBeUndefined();
  });

  it('counts the compressions in a dry run without a key', async () => {
    const { code, stdout } = await cli(['--dry-run'], undefined, {
      AXIOLO_API_KEY: '',
    });

    expect(code).toBe(EXIT_OK);
    expect(stdout).toContain(
      'Dry run: preparing 1 image would use up to 3 compressions.'
    );
  });

  it('keeps the build going without a key and explains it', async () => {
    const { code, stdout, stderr } = await cli([], undefined, { AXIOLO_API_KEY: '' });

    expect(code).toBe(EXIT_OK);
    expect(stderr).toContain('No API key, so only copies from earlier runs are used.');
    expect(stdout).toContain('not prepared, next/image serves it');
    expect(stdout).toContain(
      "next/image keeps serving the image that wasn't prepared."
    );
    expect(stdout).toContain('Set AXIOLO_API_KEY to prepare the rest.');
  });

  it('exits with 1 under --strict when an image was not prepared', async () => {
    const fake = fakeApi({
      compress: () => jsonResponse(429, { detail: 'Monthly limit reached.' }),
    });

    const { code, stdout } = await cli(['--strict'], fake.fetch);

    expect(code).toBe(EXIT_NOT_PREPARED);
    expect(stdout).toContain('Stopped sending images: Monthly limit reached.');
  });

  it.each([
    [['--widths', 'big'], /--widths must be a whole number from 16 to 8192/],
    [['--quality', '101'], /--quality must be a whole number from 0 to 100/],
    [['--avif-quality', '101'], /--avif-quality must be a whole number from 0 to 100/],
    [['--formats', 'avif'], /--formats: The last format/],
    [['--nope'], /Unknown option/],
    [['public'], /Unexpected argument/],
  ])('rejects %j', async (argv, message) => {
    const { code, stderr } = await cli(argv);

    expect(code).toBe(EXIT_USAGE);
    expect(stderr).toMatch(message);
  });

  it('needs a project folder', async () => {
    await project.remove('package.json');

    const { code, stderr } = await cli([]);

    expect(code).toBe(EXIT_USAGE);
    expect(stderr).toContain('No package.json');
  });

  it('shows help and the version', async () => {
    expect((await cli(['--help'])).stdout).toContain('Usage: axiolo-next [options]');
    expect((await cli(['-v'])).stdout).toMatch(/^\d+\.\d+\.\d+/);
  });
});
