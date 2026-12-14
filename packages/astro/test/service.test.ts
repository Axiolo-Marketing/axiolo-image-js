import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearRegisteredOutputs, isRegisteredOutput, sha256Hex } from '@axiolo/image';

import {
  fakeApi,
  fakeJpeg,
  jsonResponse,
  stubFetch,
  bytes,
} from '../../image/test/helpers.js';
import service from '../src/service.js';
import { resetBuildState, sharedState } from '../src/shared.js';
import type { AxioloServiceConfig } from '../src/shared.js';

vi.mock('../../image/src/sleep.js', () => ({
  sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
}));

const SHARP_OUTPUT = new Uint8Array([7, 7, 7]);
const sharpTransform = vi.hoisted(() =>
  vi.fn<
    (
      input: Uint8Array,
      options: { format?: string }
    ) => Promise<{ data: Uint8Array; format: string }>
  >()
);
vi.mock('astro/assets/services/sharp', () => ({
  default: { transform: sharpTransform },
}));

type TransformArgs = Parameters<typeof service.transform>;

const logFn = () => vi.fn<(message: string) => void>();

function logger() {
  return { info: logFn(), warn: logFn(), error: logFn(), debug: logFn() };
}

function imageConfig(config: AxioloServiceConfig = {}): TransformArgs[2] {
  return {
    service: {
      entrypoint: '@axiolo/astro/service',
      config: { command: 'build', baseUrl: 'https://api.test', ...config },
    },
  } as unknown as TransformArgs[2];
}

function transform(
  input: Uint8Array,
  options: Record<string, unknown>,
  config: AxioloServiceConfig = {},
  log = logger()
) {
  return service.transform(
    input,
    { src: '/src/assets/photo.jpg', ...options } as TransformArgs[1],
    imageConfig(config),
    log as unknown as TransformArgs[3]
  );
}

function animatedGif(): Uint8Array {
  const frame = [
    0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0,
  ];
  return new Uint8Array([
    ...bytes('GIF89a'),
    1,
    0,
    1,
    0,
    0,
    0,
    0,
    ...frame,
    ...frame,
    0x3b,
  ]);
}

beforeEach(() => {
  resetBuildState();
  clearRegisteredOutputs();
  sharedState().apiKey = 'key_test';
  sharpTransform.mockReset();
  sharpTransform.mockImplementation(
    async (_input: Uint8Array, options: { format?: string }) => ({
      data: SHARP_OUTPUT,
      format: options.format ?? 'webp',
    })
  );
});

describe('transform', () => {
  it('compresses with the API during a build', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const input = fakeJpeg(100);

    const result = await transform(input, {
      format: 'webp',
      quality: 'high',
      width: 400,
      height: 300,
      position: 'left top',
    });

    expect(result).toEqual({ data: input.slice(0, 50), format: 'webp' });
    expect(api.requests.at(-1)?.fields).toMatchObject({
      output_format: 'webp',
      quality: '80',
      lossless: 'false',
      resize_mode: 'pixels',
      resize_width: '400',
      resize_height: '300',
      resize_fit: 'cover',
      resize_position: 'left top',
    });
    expect(api.requests.at(-1)?.filename).toBe('photo.jpg');
    expect(api.requests[0]?.headers.get('x-api-key')).toBe('key_test');
    expect(isRegisteredOutput(sha256Hex(result.data))).toBe(true);
    expect(sharpTransform).not.toHaveBeenCalled();
  });

  it('defaults to quality 80 and webp', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);

    await transform(fakeJpeg(100), {});

    expect(api.requests[0]?.fields).toMatchObject({
      output_format: 'webp',
      quality: '80',
    });
  });

  it('uses Sharp during astro dev unless dev is true', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const log = logger();

    const result = await transform(
      fakeJpeg(100),
      { format: 'avif' },
      { command: 'dev' },
      log
    );

    expect(result.data).toBe(SHARP_OUTPUT);
    expect(api.requests).toHaveLength(0);
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('astro dev'));

    await transform(fakeJpeg(100), { format: 'avif' }, { command: 'dev', dev: true });
    expect(api.requests.length).toBeGreaterThan(0);
  });

  it('falls back to Sharp without an API key and logs it once', async () => {
    sharedState().apiKey = undefined;
    vi.stubEnv('AXIOLO_API_KEY', '');
    const log = logger();

    await transform(fakeJpeg(100), { format: 'webp' }, {}, log);
    await transform(fakeJpeg(120), { format: 'webp' }, {}, log);

    expect(sharpTransform).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('AXIOLO_API_KEY'));
  });

  it('stops calling the API after the monthly limit', async () => {
    const { fetch, requests } = stubFetch(() =>
      jsonResponse(429, {
        detail: 'Monthly limit reached.',
        error_code: 'monthly_limit_exceeded',
      })
    );
    vi.stubGlobal('fetch', fetch);
    const log = logger();

    await transform(fakeJpeg(100, 1), { format: 'webp' }, {}, log);
    await transform(fakeJpeg(100, 2), { format: 'webp' }, {}, log);

    expect(requests).toHaveLength(1);
    expect(sharpTransform).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('monthly compression limit')
    );
  });

  it.each([
    [
      402,
      {
        detail: JSON.stringify({
          detail: 'Insufficient credits.',
          error_code: 'insufficient_credits',
        }),
      },
      {},
    ],
    [422, { detail: 'Already small.' }, { 'X-Error-Code': 'not_smaller' }],
  ])('falls back to Sharp on HTTP %i', async (status, body, headers) => {
    const { fetch } = stubFetch((request) =>
      request.file ? jsonResponse(status, body, headers) : jsonResponse(404, {})
    );
    vi.stubGlobal('fetch', fetch);

    const result = await transform(fakeJpeg(100), { format: 'webp' });

    expect(result.data).toBe(SHARP_OUTPUT);
    expect(isRegisteredOutput(sha256Hex(SHARP_OUTPUT))).toBe(true);
  });

  it('throws instead when fallback is error', async () => {
    const { fetch } = stubFetch(() =>
      jsonResponse(401, { detail: 'Invalid API key.' })
    );
    vi.stubGlobal('fetch', fetch);

    await expect(
      transform(fakeJpeg(100), { format: 'webp' }, { fallback: 'error' })
    ).rejects.toThrow(/couldn't compress \/src\/assets\/photo\.jpg/);
    expect(sharpTransform).not.toHaveBeenCalled();
  });

  it('throws without an API key when fallback is error', async () => {
    sharedState().apiKey = undefined;
    vi.stubEnv('AXIOLO_API_KEY', '');

    await expect(
      transform(fakeJpeg(100), { format: 'webp' }, { fallback: 'error' })
    ).rejects.toThrow(/no API key/);
  });

  it('keeps animations and backgrounds with Sharp', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);

    await transform(animatedGif(), { format: 'webp' });
    await transform(fakeJpeg(100), { format: 'png', background: '#fff' });

    expect(api.requests).toHaveLength(0);
    expect(sharpTransform).toHaveBeenCalledTimes(2);
  });

  it('does not register a Sharp passthrough as an output', async () => {
    const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    sharpTransform.mockImplementation(async (input: Uint8Array) => ({
      data: input,
      format: 'svg',
    }));

    await transform(fakeJpeg(), { format: 'svg' });
    await transform(svg, { src: '/icon.svg', format: 'png' });

    expect(isRegisteredOutput(sha256Hex(fakeJpeg()))).toBe(false);
    expect(isRegisteredOutput(sha256Hex(svg))).toBe(false);
  });

  it('sends an animated GIF to GIF through the API', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);

    await transform(animatedGif(), { format: 'gif' });

    expect(api.requests.at(-1)?.fields.output_format).toBe('gif');
    expect(sharpTransform).not.toHaveBeenCalled();
  });

  it('optimizes SVG to SVG without resizing', async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const svg = bytes(
      `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(50)}</svg>`
    );

    const result = await transform(svg, {
      src: '/icon.svg',
      format: 'svg',
      width: 24,
      height: 24,
    });

    expect(result.format).toBe('svg');
    expect(api.requests.at(-1)?.fields.output_format).toBe('svg');
    expect(api.requests.at(-1)?.fields.resize_mode).toBeUndefined();
  });

  it("leaves Astro's SVG rules to Sharp", async () => {
    const api = fakeApi();
    vi.stubGlobal('fetch', api.fetch);
    const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

    await transform(svg, { src: '/icon.svg', format: 'png' });
    await transform(fakeJpeg(), { format: 'svg' });

    expect(api.requests).toHaveLength(0);
    expect(sharpTransform).toHaveBeenCalledTimes(2);
  });
});

describe('service', () => {
  it('delegates URL and attribute handling to the base service', async () => {
    const { baseService } = await import('astro/assets');

    expect(service.getURL).toBe(baseService.getURL);
    expect(service.parseURL).toBe(baseService.parseURL);
    expect(service.getHTMLAttributes).toBe(baseService.getHTMLAttributes);
    expect(service.getSrcSet).toBe(baseService.getSrcSet);
    expect(service.validateOptions).toBe(baseService.validateOptions);
    expect(service.propertiesToHash).toEqual([
      'src',
      'width',
      'height',
      'format',
      'quality',
      'fit',
      'position',
      'background',
    ]);
  });
});
