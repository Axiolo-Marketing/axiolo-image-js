import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClient } from '../src/client.js';
import { AxioloError, isAxioloError } from '../src/errors.js';
import { sleep } from '../src/sleep.js';
import { VERSION } from '../src/version.js';
import {
  BASE_URL,
  fakeApi,
  fakeJpeg,
  imageResponse,
  jsonResponse,
  sha256,
  stubFetch,
} from './helpers.js';
import type { RecordedRequest } from './helpers.js';

vi.mock('../src/sleep.js', () => ({
  sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
}));

const sleepMock = vi.mocked(sleep);

async function rejection(promise: Promise<unknown>): Promise<AxioloError> {
  try {
    await promise;
  } catch (error) {
    if (isAxioloError(error)) return error;
    throw error;
  }
  throw new Error('Expected the promise to reject');
}

function client(fetch: typeof globalThis.fetch, options: Record<string, unknown> = {}) {
  return createClient({ apiKey: 'key_test', baseUrl: BASE_URL, fetch, ...options });
}

beforeEach(() => {
  sleepMock.mockClear();
});

describe('compress', () => {
  it('checks the hash first, then uploads on a 404', async () => {
    const api = fakeApi();
    const input = fakeJpeg(100);

    const result = await client(api.fetch).compress(input, {
      format: 'webp',
      quality: 70,
    });

    expect(api.requests).toHaveLength(2);
    const [check, upload] = api.requests;
    expect(check?.method).toBe('POST');
    expect(check?.url.href).toBe(`${BASE_URL}/api/imagecompress/sync`);
    expect(check?.file).toBeUndefined();
    expect(check?.fields).toEqual({
      source_sha256: sha256(input),
      output_format: 'webp',
      quality: '70',
      lossless: 'false',
      strip_metadata: 'true',
    });
    expect(upload?.file).toEqual(input);
    expect(upload?.filename).toBe('image.jpg');
    expect(upload?.fields.source_sha256).toBe(sha256(input));
    expect(result).toEqual({
      data: input.slice(0, 50),
      format: 'webp',
      cache: 'MISS',
      originalSize: 100,
      compressedSize: 50,
      width: 800,
      height: 600,
    });
  });

  it('returns a server cache hit without uploading', async () => {
    const api = fakeApi();
    const input = fakeJpeg(100);
    await client(api.fetch).compress(input, { format: 'webp' });

    const again = await client(api.fetch).compress(input, { format: 'webp' });

    expect(api.requests).toHaveLength(3);
    expect(api.requests[2]?.file).toBeUndefined();
    expect(again.cache).toBe('HIT');
    expect(again.data).toEqual(input.slice(0, 50));
  });

  it('sends the API key and User-Agent on every request', async () => {
    const api = fakeApi();
    await client(api.fetch).compress(fakeJpeg(), { format: 'avif' });

    for (const request of api.requests) {
      expect(request.headers.get('x-api-key')).toBe('key_test');
      expect(request.headers.get('user-agent')).toBe(`axiolo-image-js/${VERSION}`);
    }
  });

  it('sends resize fields only when a width or height is set', async () => {
    const api = fakeApi();
    await client(api.fetch).compress(fakeJpeg(), {
      format: 'jpeg',
      fit: 'cover',
      position: 'left top',
    });
    expect(api.requests[0]?.fields.resize_mode).toBeUndefined();
    expect(api.requests[0]?.fields.resize_fit).toBeUndefined();

    await client(api.fetch).compress(fakeJpeg(80), {
      format: 'jpeg',
      width: 640,
      height: 480,
      fit: 'cover',
      position: '25% 75%',
      lossless: true,
      stripMetadata: false,
    });
    expect(api.requests.at(-1)?.fields).toMatchObject({
      output_format: 'jpeg',
      lossless: 'true',
      strip_metadata: 'false',
      resize_mode: 'pixels',
      resize_width: '640',
      resize_height: '480',
      resize_fit: 'cover',
      resize_position: '25% 75%',
    });

    await client(api.fetch).compress(fakeJpeg(90), { format: 'png', width: 300 });
    const fields = api.requests.at(-1)?.fields ?? {};
    expect(fields.resize_width).toBe('300');
    expect('resize_height' in fields).toBe(false);
    expect('resize_fit' in fields).toBe(false);
  });

  it('polls the status after a 202, then repeats the upload', async () => {
    const api = fakeApi({ pendingOnce: true });
    const input = fakeJpeg(120);

    const result = await client(api.fetch).compress(input, { format: 'webp' });

    expect(
      api.requests.map((request) => `${request.method} ${request.url.pathname}`)
    ).toEqual([
      'POST /api/imagecompress/sync',
      'POST /api/imagecompress/sync',
      'GET /api/imagecompress/status/task-1',
      'POST /api/imagecompress/sync',
    ]);
    expect(api.requests[3]?.file).toEqual(input);
    expect(sleepMock).toHaveBeenCalledWith(2000);
    expect(result.data).toEqual(input.slice(0, 60));
  });

  it('keeps polling while the task is pending', async () => {
    let polls = 0;
    let uploads = 0;
    const { fetch } = stubFetch((request) => {
      if (request.url.pathname.startsWith('/api/imagecompress/status/')) {
        polls += 1;
        return jsonResponse(200, { status: polls < 3 ? 'processing' : 'success' });
      }
      if (!request.file) return jsonResponse(404, { detail: 'miss' });
      uploads += 1;
      return uploads === 1
        ? jsonResponse(202, { task_id: 'abc', status: 'processing' })
        : imageResponse(new Uint8Array([1, 2, 3]));
    });

    const result = await client(fetch, { pollIntervalMs: 50 }).compress(fakeJpeg(), {
      format: 'webp',
    });

    expect(polls).toBe(3);
    expect(sleepMock.mock.calls.map(([ms]) => ms)).toEqual([50, 50, 50]);
    expect(result.data).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('throws not_smaller when the polled task fails with not_smaller', async () => {
    const { fetch } = stubFetch((request) => {
      if (request.url.pathname.startsWith('/api/imagecompress/status/')) {
        return jsonResponse(200, {
          status: 'failed',
          error: 'Already as small as it gets.',
          error_code: 'not_smaller',
        });
      }
      if (!request.file) return jsonResponse(404, { detail: 'miss' });
      return jsonResponse(202, { task_id: 't9', status: 'processing' });
    });

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe('not_smaller');
    expect(error.taskId).toBe('t9');
    expect(error.message).toBe('Already as small as it gets.');
  });

  it('gives up waiting after maxWaitMs', async () => {
    const { fetch } = stubFetch((request) => {
      if (!request.file) return jsonResponse(404, { detail: 'miss' });
      return jsonResponse(202, { task_id: 'slow', status: 'processing' });
    });

    const error = await rejection(
      client(fetch, { maxWaitMs: 0 }).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe('timeout');
  });

  it('maps a 422 with X-Error-Code not_smaller to not_smaller', async () => {
    const { fetch } = stubFetch((request) =>
      request.file
        ? jsonResponse(
            422,
            { detail: 'This image is already optimized.' },
            { 'X-Error-Code': 'not_smaller' }
          )
        : jsonResponse(404, { detail: 'miss' })
    );

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'jpeg', lossless: true })
    );

    expect(error).toBeInstanceOf(AxioloError);
    expect(error.code).toBe('not_smaller');
    expect(error.status).toBe(422);
    expect(error.message).toBe('This image is already optimized.');
  });

  it('maps any other 422 to compression_failed', async () => {
    const { fetch } = stubFetch((request) =>
      request.file
        ? jsonResponse(422, { detail: 'Encoder crashed.' })
        : jsonResponse(404, {})
    );

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'avif' })
    );

    expect(error.code).toBe('compression_failed');
    expect(error.message).toBe('Encoder crashed.');
  });

  it('parses the JSON string FastAPI puts in a 402 detail', async () => {
    const detail = JSON.stringify({
      detail: 'Insufficient credits.',
      error_code: 'insufficient_credits',
      credits_required: 2,
      credits_available: 0,
    });
    const { fetch } = stubFetch((request) =>
      request.file ? jsonResponse(402, { detail }) : jsonResponse(404, {})
    );

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe('insufficient_credits');
    expect(error.status).toBe(402);
    expect(error.creditsRequired).toBe(2);
    expect(error.creditsAvailable).toBe(0);
    expect(error.message).toContain('Insufficient credits.');
  });

  it('handles a 402 body that is not JSON', async () => {
    const { fetch } = stubFetch(
      () => new Response('Payment Required', { status: 402 })
    );

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe('insufficient_credits');
    expect(error.creditsRequired).toBeUndefined();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [400, 'invalid_request'],
    [413, 'invalid_request'],
    [415, 'invalid_request'],
  ] as const)('maps HTTP %i to %s', async (status, code) => {
    const { fetch } = stubFetch(() =>
      jsonResponse(status, { detail: 'Server says no.' })
    );

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
    expect(error.message).toContain('Server says no.');
  });

  it('joins FastAPI validation errors into the message', async () => {
    const { fetch } = stubFetch(() =>
      jsonResponse(400, {
        detail: [{ msg: 'quality is too high' }, { msg: 'bad fit' }],
      })
    );

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.message).toBe('quality is too high. bad fit');
  });

  it('rejects bad options before any request', async () => {
    const { fetch, requests } = stubFetch(() => jsonResponse(500, {}));
    const api = client(fetch);

    await expect(
      api.compress(fakeJpeg(), { format: 'webp', quality: 101 })
    ).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(
      api.compress(fakeJpeg(), { format: 'bmp' as 'webp' })
    ).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(
      api.compress(fakeJpeg(), { format: 'webp', width: 0 })
    ).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(requests).toHaveLength(0);
  });

  it('throws missing_api_key without sending anything', async () => {
    vi.stubEnv('AXIOLO_API_KEY', '');
    const { fetch, requests } = stubFetch(() => jsonResponse(500, {}));

    const error = await rejection(
      createClient({ baseUrl: BASE_URL, fetch }).compress(fakeJpeg(), {
        format: 'webp',
      })
    );

    expect(error.code).toBe('missing_api_key');
    expect(error.message).toContain('https://compressor.axiolo.com/settings');
    expect(requests).toHaveLength(0);
  });

  it('reads the API key and base URL from the environment', async () => {
    vi.stubEnv('AXIOLO_API_KEY', 'key_from_env');
    vi.stubEnv('AXIOLO_BASE_URL', 'https://env.test/');
    const api = fakeApi();

    const compressor = createClient({ fetch: api.fetch });
    await compressor.compress(fakeJpeg(), { format: 'webp' });

    expect(compressor.baseUrl).toBe('https://env.test');
    expect(api.requests[0]?.url.origin).toBe('https://env.test');
    expect(api.requests[0]?.headers.get('x-api-key')).toBe('key_from_env');
  });
});

describe('retries', () => {
  it('retries 5xx answers with exponential backoff and jitter', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    let calls = 0;
    const { fetch } = stubFetch(() => {
      calls += 1;
      return calls <= 3
        ? jsonResponse(503, { detail: 'busy' })
        : imageResponse(new Uint8Array([9]));
    });

    const result = await client(fetch).compress(fakeJpeg(), { format: 'webp' });

    expect(result.data).toEqual(new Uint8Array([9]));
    expect(sleepMock.mock.calls.map(([ms]) => ms)).toEqual([750, 1250, 2250]);
  });

  it('throws server after the retries run out', async () => {
    const { fetch, requests } = stubFetch(() =>
      jsonResponse(502, { detail: 'Bad gateway' })
    );

    const error = await rejection(
      client(fetch, { retries: 2 }).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe('server');
    expect(error.status).toBe(502);
    expect(requests).toHaveLength(3);
  });

  it('retries network errors, then throws network', async () => {
    const { fetch, requests } = stubFetch(() => {
      throw new TypeError('fetch failed');
    });

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe('network');
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(error.message).toContain('https://api.test');
    expect(requests).toHaveLength(4);
    expect(sleepMock).toHaveBeenCalledTimes(3);
  });

  it('recovers from a network error', async () => {
    const api = fakeApi();
    let calls = 0;
    const flaky: typeof globalThis.fetch = async (input, init) => {
      calls += 1;
      if (calls === 1) throw new TypeError('socket hang up');
      return api.fetch(input, init);
    };

    const result = await client(flaky).compress(fakeJpeg(64), { format: 'webp' });

    expect(result.data.length).toBe(32);
    expect(sleepMock).toHaveBeenCalledTimes(1);
  });
});

describe('rate limits', () => {
  it('waits Retry-After seconds on a per-minute 429 and tries again', async () => {
    let calls = 0;
    const { fetch } = stubFetch(() => {
      calls += 1;
      return calls === 1
        ? jsonResponse(
            429,
            { detail: 'Slow down', error_code: 'rate_limit_exceeded' },
            { 'Retry-After': '7' }
          )
        : imageResponse(new Uint8Array([1]));
    });

    await client(fetch).compress(fakeJpeg(), { format: 'webp' });

    expect(sleepMock).toHaveBeenCalledWith(7000);
  });

  it('stops after five waits with rate_limited', async () => {
    const { fetch, requests } = stubFetch(() =>
      jsonResponse(429, { error_code: 'rate_limit_exceeded' }, { 'Retry-After': '60' })
    );

    const error = await rejection(
      client(fetch).compress(fakeJpeg(), { format: 'webp' })
    );

    expect(error.code).toBe('rate_limited');
    expect(error.retryAfter).toBe(60);
    expect(requests).toHaveLength(6);
    expect(sleepMock).toHaveBeenCalledTimes(5);
  });

  it('counts rate limit waits apart from retries', async () => {
    let calls = 0;
    const { fetch } = stubFetch(() => {
      calls += 1;
      if (calls <= 5) return jsonResponse(429, {}, { 'Retry-After': '1' });
      if (calls <= 8) return jsonResponse(500, {});
      return imageResponse(new Uint8Array([5]));
    });

    const result = await client(fetch).compress(fakeJpeg(), { format: 'webp' });

    expect(result.data).toEqual(new Uint8Array([5]));
    expect(calls).toBe(9);
  });

  it.each(['monthly_limit_exceeded', 'rate_limit_exceeded'])(
    'treats a 429 without Retry-After as the monthly limit (%s)',
    async (errorCode) => {
      const { fetch, requests } = stubFetch(() =>
        jsonResponse(429, { detail: 'Monthly limit reached.', error_code: errorCode })
      );

      const error = await rejection(
        client(fetch).compress(fakeJpeg(), { format: 'webp' })
      );

      expect(error.code).toBe('monthly_limit_exceeded');
      expect(error.message).toBe('Monthly limit reached.');
      expect(requests).toHaveLength(1);
      expect(sleepMock).not.toHaveBeenCalled();
    }
  );
});

describe('concurrency', () => {
  it('keeps at most `concurrency` requests in flight', async () => {
    let active = 0;
    let peak = 0;
    const { fetch } = stubFetch(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return imageResponse(new Uint8Array([1]));
    });
    const compressor = client(fetch, { concurrency: 2 });

    await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        compressor.compress(fakeJpeg(32, index), { format: 'webp' })
      )
    );

    expect(peak).toBe(2);
  });
});

describe('local cache', () => {
  let cacheDir: string;

  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'axiolo-cache-'));
  });

  afterEach(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('answers a repeat request without the network', async () => {
    const api = fakeApi();
    const input = fakeJpeg(100);
    const first = await client(api.fetch, { cacheDir }).compress(input, {
      format: 'webp',
      width: 400,
    });
    const requestCount = api.requests.length;

    const second = await client(api.fetch, { cacheDir }).compress(input, {
      format: 'webp',
      width: 400,
    });

    expect(api.requests).toHaveLength(requestCount);
    expect(second.cache).toBe('LOCAL');
    expect(second.data).toEqual(first.data);
    expect(second).toMatchObject({
      format: 'webp',
      originalSize: 100,
      compressedSize: 50,
      width: 400,
    });
    expect((await readdir(cacheDir)).toSorted()).toHaveLength(2);
  });

  it('keeps a STALE result out of the local cache', async () => {
    const api = fakeApi({
      compress: (input) =>
        imageResponse(input.slice(0, 40), {
          'Content-Type': 'image/webp',
          'X-Cache': 'STALE',
          'X-Output-Format': 'webp',
        }),
    });
    const input = fakeJpeg(100);
    const first = await client(api.fetch, { cacheDir }).compress(input, {
      format: 'webp',
    });
    const requestCount = api.requests.length;

    const second = await client(api.fetch, { cacheDir }).compress(input, {
      format: 'webp',
    });

    expect([first.cache, second.cache]).toEqual(['STALE', 'STALE']);
    expect(api.requests.length).toBeGreaterThan(requestCount);
    expect(await readdir(cacheDir)).toHaveLength(0);
  });

  it('keys entries by options', async () => {
    const api = fakeApi();
    const input = fakeJpeg(100);
    await client(api.fetch, { cacheDir }).compress(input, { format: 'webp' });
    const requestCount = api.requests.length;

    await client(api.fetch, { cacheDir }).compress(input, { format: 'avif' });

    expect(api.requests.length).toBeGreaterThan(requestCount);
  });

  it('works without an API key on a hit', async () => {
    const api = fakeApi();
    const input = fakeJpeg(100);
    await client(api.fetch, { cacheDir }).compress(input, { format: 'webp' });
    vi.stubEnv('AXIOLO_API_KEY', '');

    const result = await createClient({
      baseUrl: BASE_URL,
      cacheDir,
      fetch: api.fetch,
    }).compress(input, {
      format: 'webp',
    });

    expect(result.cache).toBe('LOCAL');
  });
});

function variantRequests(requests: RecordedRequest[]): RecordedRequest[] {
  return requests.filter(
    (request) => request.url.pathname === '/api/imagecompress/variants'
  );
}

describe('compressVariants', () => {
  const SETS = [
    { format: 'avif' as const, quality: 45, widths: [384, 640, null] },
    { format: 'webp' as const, quality: 75, widths: [384, 640, null] },
  ];

  it('checks by hash, uploads once on a 404, and counts each format once', async () => {
    const fake = fakeApi();
    const input = fakeJpeg(400);

    const result = await client(fake.fetch).compressVariants(input, {
      sets: SETS,
      filename: 'hero.jpg',
    });

    const [check, upload] = variantRequests(fake.requests);
    expect(check?.file).toBeUndefined();
    expect(check?.fields.source_sha256).toBe(sha256(input));
    expect(upload?.filename).toBe('hero.jpg');
    expect(JSON.parse(upload?.fields.sets ?? '')).toEqual(SETS);
    expect(upload?.fields).toMatchObject({ lossless: 'false', strip_metadata: 'true' });
    expect(result.sourceSha256).toBe(sha256(input));
    expect(result.compressions).toBe(3);
    expect(result.copies.map((copy) => [copy.format, copy.width, copy.status])).toEqual(
      [
        ['avif', 384, 'ready'],
        ['avif', 640, 'ready'],
        ['avif', null, 'ready'],
        ['webp', 384, 'ready'],
        ['webp', 640, 'ready'],
        ['webp', null, 'ready'],
      ]
    );
    expect(result.copies.every((copy) => copy.cache === 'MISS')).toBe(true);
  });

  it('makes each ready copy available to compress as a free cache hit', async () => {
    const fake = fakeApi();
    const input = fakeJpeg(400);
    const api = client(fake.fetch);
    await api.compressVariants(input, { sets: SETS });

    const copy = await api.compress(input, { format: 'avif', quality: 45, width: 640 });

    expect(copy.cache).toBe('HIT');
    expect(fake.requests.filter((request) => request.file !== undefined)).toHaveLength(
      1
    );
  });

  it('sends nothing more when every copy was made before', async () => {
    const fake = fakeApi();
    const input = fakeJpeg(400);
    await client(fake.fetch).compressVariants(input, { sets: SETS });
    fake.requests.length = 0;

    const result = await client(fake.fetch).compressVariants(input, { sets: SETS });

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.file).toBeUndefined();
    expect(result.compressions).toBe(0);
    expect(result.copies.every((copy) => copy.cache === 'HIT')).toBe(true);
  });

  it('answers from the local cache without a request when every copy is there', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'axiolo-variants-'));
    try {
      const fake = fakeApi();
      const input = fakeJpeg(400);
      const api = client(fake.fetch, { cacheDir });
      await api.compressVariants(input, { sets: SETS });
      for (const width of [384, 640, undefined]) {
        await api.compress(input, { format: 'avif', quality: 45, width });
        await api.compress(input, { format: 'webp', quality: 75, width });
      }
      fake.requests.length = 0;

      const result = await client(fake.fetch, {
        cacheDir,
        apiKey: '',
      }).compressVariants(input, { sets: SETS });

      expect(fake.requests).toHaveLength(0);
      expect(result.compressions).toBe(0);
      expect(result.copies).toHaveLength(6);
      expect(result.copies.every((copy) => copy.cache === 'LOCAL')).toBe(true);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('asks again after a 202 and adds up what each answer counted', async () => {
    const answers = [
      jsonResponse(404, { detail: 'Upload the file.' }),
      jsonResponse(202, {
        status: 'processing',
        compressions: 3,
        credits: 3,
        sets: [],
      }),
      jsonResponse(200, {
        status: 'done',
        compressions: 0,
        credits: 0,
        returned: { compressions: 1, credits: 1 },
        sets: [
          {
            format: 'webp',
            quality: 75,
            copies: [{ width: null, status: 'not_smaller', error: 'Already small.' }],
          },
        ],
      }),
    ];
    const { fetch, requests } = stubFetch(() => answers.shift() as Response);

    const result = await client(fetch).compressVariants(fakeJpeg(), { sets: SETS });

    expect(requests.map((request) => request.file !== undefined)).toEqual([
      false,
      true,
      false,
    ]);
    expect(sleepMock).toHaveBeenCalledWith(2000);
    expect(result).toMatchObject({ compressions: 2, credits: 2 });
    expect(result.copies).toEqual([
      {
        format: 'webp',
        quality: 75,
        width: null,
        status: 'not_smaller',
        error: 'Already small.',
      },
    ]);
  });

  it('gives up waiting after maxWaitMs', async () => {
    const { fetch } = stubFetch(() =>
      jsonResponse(202, { status: 'processing', compressions: 0, sets: [] })
    );

    const error = await rejection(
      client(fetch, { maxWaitMs: 0 }).compressVariants(fakeJpeg(), { sets: SETS })
    );

    expect(error.code).toBe('timeout');
  });

  it('splits long width lists into sets the API takes', async () => {
    const fake = fakeApi();
    const widths = [100, 200, 300, 400, 500, 600, 700, 800, null];
    const sets = ['avif', 'jxl', 'webp', 'jpeg', 'png'].flatMap((format) => [
      { format: format as 'avif', quality: 70, widths },
      { format: format as 'avif', quality: 50, widths: [100] },
    ]);

    const result = await client(fake.fetch).compressVariants(fakeJpeg(400), { sets });

    const sent = variantRequests(fake.requests)
      .filter((request) => request.file !== undefined)
      .map((request) => JSON.parse(request.fields.sets ?? '') as unknown[]);
    expect(sent.map((batch) => batch.length)).toEqual([10, 5]);
    expect(sent[0]?.slice(0, 2)).toEqual([
      { format: 'avif', quality: 70, widths: [100, 200, 300, 400, 500, 600] },
      { format: 'avif', quality: 70, widths: [700, 800, null] },
    ]);
    expect(result.copies).toHaveLength(50);
  });

  it('throws the monthly limit like compress does', async () => {
    const { fetch } = stubFetch(() =>
      jsonResponse(429, {
        detail: 'Monthly limit reached.',
        error_code: 'rate_limit_exceeded',
      })
    );

    const error = await rejection(
      client(fetch).compressVariants(fakeJpeg(), { sets: SETS })
    );

    expect(error.code).toBe('monthly_limit_exceeded');
  });

  it.each([
    [[], 'at least one set'],
    [[{ format: 'gif', quality: 75, widths: [384] }], 'format must be one of'],
    [[{ format: 'webp', quality: 101, widths: [384] }], 'quality must be'],
    [[{ format: 'webp', quality: 75, widths: [] }], 'at least one width'],
    [[{ format: 'webp', quality: 75, widths: [0] }], 'width must be'],
  ])('rejects bad sets before any request: %j', async (sets, message) => {
    const { fetch, requests } = stubFetch(() => jsonResponse(500, {}));

    const error = await rejection(
      client(fetch).compressVariants(fakeJpeg(), {
        sets: sets as Parameters<
          ReturnType<typeof client>['compressVariants']
        >[1]['sets'],
      })
    );

    expect(error.code).toBe('invalid_request');
    expect(error.message).toContain(message);
    expect(requests).toHaveLength(0);
  });
});

describe('compressPdf', () => {
  it('uploads to the PDF endpoint and downloads the result', async () => {
    const api = fakeApi();
    const input = new TextEncoder().encode(`%PDF-1.7\n${'x'.repeat(200)}`);

    const result = await client(api.fetch).compressPdf(input, { preset: 'ebook' });

    const [upload, download] = api.requests;
    expect(upload?.url.pathname).toBe('/api/pdfcompress');
    expect(upload?.url.searchParams.get('quality_level')).toBe('3');
    expect(upload?.filename).toBe('document.pdf');
    expect(download?.method).toBe('GET');
    expect(download?.headers.get('x-api-key')).toBe('key_test');
    expect(result).toEqual({
      data: input.slice(0, Math.ceil(input.length / 2)),
      originalSize: input.length,
      compressedSize: Math.ceil(input.length / 2),
      formFieldsKept: false,
      presetUsed: 'ebook',
      imagesDownsampled: false,
    });
  });

  it('defaults to prepress and reports the preset the server used', async () => {
    const { fetch, requests } = stubFetch((request) =>
      request.method === 'POST'
        ? jsonResponse(200, {
            file_url: 'https://files.test/static/compressed/a/b.pdf',
            original_size: 1000,
            compressed_size: 400,
            form_fields_kept: true,
            quality_level: 4,
            images_downsampled: true,
          })
        : new Response(new Uint8Array([1, 2, 3, 4]))
    );

    const result = await client(fetch).compressPdf(new Uint8Array([1]));

    expect(requests[0]?.url.searchParams.get('quality_level')).toBe('1');
    // The download is on another origin, so the key isn't sent there
    expect(requests[1]?.headers.get('x-api-key')).toBeNull();
    expect(result).toMatchObject({
      formFieldsKept: true,
      presetUsed: 'screen',
      imagesDownsampled: true,
    });
  });

  it('throws not_smaller on a 422 with X-Error-Code', async () => {
    const { fetch } = stubFetch(() =>
      jsonResponse(
        422,
        { detail: 'This PDF is already compressed.' },
        { 'X-Error-Code': 'not_smaller' }
      )
    );

    const error = await rejection(client(fetch).compressPdf(new Uint8Array([1])));

    expect(error.code).toBe('not_smaller');
    expect(error.message).toBe('This PDF is already compressed.');
  });

  it('rejects an unknown preset', async () => {
    const { fetch } = stubFetch(() => jsonResponse(500, {}));

    await expect(
      client(fetch).compressPdf(new Uint8Array([1]), { preset: 'tiny' as 'screen' })
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
});

describe('createClient', () => {
  it('rejects a base URL that is not http(s)', () => {
    expect(() => createClient({ baseUrl: 'ftp://example.com' })).toThrow(TypeError);
    expect(() => createClient({ baseUrl: 'not a url' })).toThrow(TypeError);
  });

  it('drops trailing slashes from the base URL', () => {
    expect(createClient({ baseUrl: 'https://example.com///' }).baseUrl).toBe(
      'https://example.com'
    );
  });
});
