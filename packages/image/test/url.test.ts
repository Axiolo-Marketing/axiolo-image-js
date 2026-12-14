import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { signedImageUrl } from '../src/sign.js';
import { imageUrl } from '../src/url.js';

const KEY = 'img_0123456789abcdef0123';
const SECRET = 'imgsec_test_secret';

function query(url: string): Array<[string, string]> {
  return [...new URL(url).searchParams.entries()];
}

describe('imageUrl', () => {
  it('builds the transform URL with only the params that are set', () => {
    const url = imageUrl({
      key: KEY,
      src: 'https://example.com/hero.png',
      width: 1080,
    });

    expect(url).toBe(
      'https://compressor.axiolo.com/api/img/img_0123456789abcdef0123?url=https%3A%2F%2Fexample.com%2Fhero.png&w=1080'
    );
  });

  it('orders params url, w, h, q, f, fit, pos', () => {
    const url = imageUrl({
      key: KEY,
      position: 'left top',
      fit: 'cover',
      format: 'webp',
      quality: 80,
      height: 480,
      width: 640,
      src: 'https://example.com/a.jpg',
    });

    expect(query(url).map(([name]) => name)).toEqual([
      'url',
      'w',
      'h',
      'q',
      'f',
      'fit',
      'pos',
    ]);
  });

  it('encodes the source URL with URLSearchParams', () => {
    const src = 'https://example.com/photos/a b.jpg?x=1&y=2';
    const url = imageUrl({ key: KEY, src, width: 640, baseUrl: 'https://img.test/' });

    expect(url).toBe(
      'https://img.test/api/img/img_0123456789abcdef0123?url=https%3A%2F%2Fexample.com%2Fphotos%2Fa+b.jpg%3Fx%3D1%26y%3D2&w=640'
    );
    expect(new URL(url).searchParams.get('url')).toBe(src);
  });

  it('rejects relative sources, empty keys and bad numbers', () => {
    expect(() => imageUrl({ key: KEY, src: '/photo.jpg' })).toThrow(TypeError);
    expect(() => imageUrl({ key: KEY, src: 'data:image/png;base64,AAAA' })).toThrow(
      TypeError
    );
    expect(() => imageUrl({ key: '', src: 'https://example.com/a.jpg' })).toThrow(
      TypeError
    );
    expect(() =>
      imageUrl({ key: KEY, src: 'https://example.com/a.jpg', width: 0 })
    ).toThrow(TypeError);
    expect(() =>
      imageUrl({ key: KEY, src: 'https://example.com/a.jpg', width: 10.5 })
    ).toThrow(TypeError);
    expect(() =>
      imageUrl({ key: KEY, src: 'https://example.com/a.jpg', quality: 101 })
    ).toThrow(TypeError);
  });

  it('rejects values the server would refuse', () => {
    const src = 'https://example.com/a.jpg';
    expect(() => imageUrl({ key: KEY, src, quality: 0 })).toThrow(TypeError);
    expect(() => imageUrl({ key: KEY, src, width: 8193 })).toThrow(TypeError);
    expect(() => imageUrl({ key: KEY, src, height: 8193 })).toThrow(TypeError);
    expect(() => imageUrl({ key: KEY, src: `${src}?${'x'.repeat(2048)}` })).toThrow(
      TypeError
    );
    expect(imageUrl({ key: KEY, src, width: 8192, quality: 1 })).toContain(
      'w=8192&q=1'
    );
  });

  it('has no Node.js imports, so it is safe in browsers', async () => {
    for (const file of ['url.ts', 'transform-params.ts', 'constants.ts', 'types.ts']) {
      const source = await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
      expect({ file, nodeImport: /from 'node:/.test(source) }).toEqual({
        file,
        nodeImport: false,
      });
      const imports = [...source.matchAll(/from '\.\/([\w-]+)\.js'/g)].map(
        (match) => `${match[1]}.ts`
      );
      const browserSafe = new Set(['transform-params.ts', 'constants.ts', 'types.ts']);
      expect(imports.filter((imported) => !browserSafe.has(imported))).toEqual([]);
    }
  });
});

describe('signedImageUrl', () => {
  it('matches the server test vector with every param', () => {
    const url = signedImageUrl({
      key: KEY,
      signingSecret: SECRET,
      src: 'https://example.com/photos/a b.jpg?x=1&y=2',
      width: 640,
      height: 480,
      quality: 80,
      format: 'webp',
      fit: 'cover',
      position: 'left top',
    });

    expect(query(url)).toEqual([
      ['url', 'https://example.com/photos/a b.jpg?x=1&y=2'],
      ['w', '640'],
      ['h', '480'],
      ['q', '80'],
      ['f', 'webp'],
      ['fit', 'cover'],
      ['pos', 'left top'],
      ['s', '7cg_bnNRAvsSEzmpqRtf-Q'],
    ]);
  });

  it('matches the server test vector with url and w', () => {
    const url = signedImageUrl({
      key: KEY,
      signingSecret: SECRET,
      src: 'https://example.com/hero.png',
      width: 1080,
    });

    expect(url).toBe(
      'https://compressor.axiolo.com/api/img/img_0123456789abcdef0123?url=https%3A%2F%2Fexample.com%2Fhero.png&w=1080&s=g1_iuLhjD06PjxHEjLX4bw'
    );
  });

  it('changes the signature when a param changes', () => {
    const base = {
      key: KEY,
      signingSecret: SECRET,
      src: 'https://example.com/hero.png',
    };
    const a = new URL(signedImageUrl({ ...base, width: 1080 })).searchParams.get('s');
    const b = new URL(signedImageUrl({ ...base, width: 1200 })).searchParams.get('s');

    expect(a).not.toBe(b);
  });

  it('requires a signing secret', () => {
    expect(() =>
      signedImageUrl({
        key: KEY,
        signingSecret: '',
        src: 'https://example.com/hero.png',
      })
    ).toThrow(TypeError);
  });
});
