import { describe, expect, it, vi } from 'vitest';

import axioloLoader, { createLoader } from '../src/index.js';

const KEY = 'img_0123456789abcdef0123';

function params(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams.entries());
}

describe('createLoader', () => {
  it('builds a transform URL that includes the width', () => {
    const loader = createLoader({ key: KEY });

    const url = loader({
      src: 'https://cdn.example.com/hero.jpg',
      width: 640,
      quality: 75,
    });

    expect(url).toBe(
      'https://compressor.axiolo.com/api/img/img_0123456789abcdef0123?url=https%3A%2F%2Fcdn.example.com%2Fhero.jpg&w=640&q=75'
    );
    expect(url).toContain('640');
  });

  it('makes relative src absolute with siteUrl', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const loader = createLoader({ key: KEY, siteUrl: 'https://example.com' });

    expect(
      params(loader({ src: '/_next/static/media/photo.abc123.jpg', width: 1080 }))
    ).toEqual({
      url: 'https://example.com/_next/static/media/photo.abc123.jpg',
      w: '1080',
    });
    expect(params(loader({ src: 'images/a.png', width: 384 })).url).toBe(
      'https://example.com/images/a.png'
    );
  });

  it('uses the siteUrl protocol for protocol-relative src', () => {
    const loader = createLoader({ key: KEY, siteUrl: 'http://example.com' });

    expect(params(loader({ src: '//cdn.example.com/a.jpg', width: 640 })).url).toBe(
      'http://cdn.example.com/a.jpg'
    );
  });

  it('passes the format and base URL through', () => {
    const loader = createLoader({
      key: KEY,
      format: 'avif',
      baseUrl: 'https://img.test/',
    });

    const url = loader({ src: 'https://example.com/a.jpg', width: 750 });

    expect(url.startsWith('https://img.test/api/img/')).toBe(true);
    expect(params(url)).toEqual({
      url: 'https://example.com/a.jpg',
      w: '750',
      f: 'avif',
    });
  });

  it.each([
    ['there is no key', { siteUrl: 'https://example.com' }, '/photo.jpg'],
    [
      'the key is blank',
      { key: '  ', siteUrl: 'https://example.com' },
      'https://example.com/a.jpg',
    ],
    ['src is a data: URL', { key: KEY }, 'data:image/png;base64,iVBORw0KGgo='],
    ['src is a blob: URL', { key: KEY }, 'blob:https://example.com/0b6c7a5e'],
    ['src is relative and there is no siteUrl', { key: KEY }, '/photo.jpg'],
  ])('returns src unchanged when %s', (_reason, options, src) => {
    vi.stubEnv('NODE_ENV', 'production');

    expect(createLoader(options)({ src, width: 640 })).toBe(src);
  });

  it('returns relative src unchanged in development', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const loader = createLoader({ key: KEY, siteUrl: 'https://example.com' });

    expect(loader({ src: '/photo.jpg', width: 640 })).toBe('/photo.jpg');
    expect(loader({ src: 'https://cdn.example.com/a.jpg', width: 640 })).toContain(
      '/api/img/'
    );
  });

  it('returns src when the options are unusable', () => {
    const loader = createLoader({ key: KEY, siteUrl: 'not a url' });
    vi.stubEnv('NODE_ENV', 'production');

    expect(loader({ src: '/photo.jpg', width: 640 })).toBe('/photo.jpg');
  });
});

describe('default loader', () => {
  it('reads the NEXT_PUBLIC_ variables', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_AXIOLO_IMAGE_KEY', KEY);
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.com');
    vi.stubEnv('NEXT_PUBLIC_AXIOLO_BASE_URL', 'https://img.test');

    const url = axioloLoader({ src: '/photo.jpg', width: 828, quality: 80 });

    expect(url).toBe(
      'https://img.test/api/img/img_0123456789abcdef0123?url=https%3A%2F%2Fexample.com%2Fphoto.jpg&w=828&q=80'
    );
  });

  it('returns src when no key is set', () => {
    vi.stubEnv('NEXT_PUBLIC_AXIOLO_IMAGE_KEY', '');

    expect(axioloLoader({ src: '/photo.jpg', width: 828 })).toBe('/photo.jpg');
  });
});
