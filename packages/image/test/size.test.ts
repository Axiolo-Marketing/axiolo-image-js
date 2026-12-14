import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { imageSize } from '../src/size.js';

import { bytes, fakePng } from './helpers.js';

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

describe('imageSize', () => {
  it.each([
    'size-30x20.jpg',
    'size-30x20.png',
    'size-30x20-lossy.webp',
    'size-30x20-lossless.webp',
    'size-30x20-alpha.webp',
    'size-30x20.avif',
  ])('reads the size of %s', (name) => {
    expect(imageSize(fixture(name))).toEqual({ width: 30, height: 20, turned: false });
  });

  it('reports a JPEG that EXIF turns a quarter', () => {
    expect(imageSize(fixture('size-30x20-turned.jpg'))).toEqual({
      width: 30,
      height: 20,
      turned: true,
    });
  });

  it.each([
    [
      'SVG',
      bytes('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"></svg>'),
    ],
    ['a PNG without an IHDR chunk', fakePng(64)],
    [
      'a JPEG cut off before its frame header',
      fixture('size-30x20.jpg').subarray(0, 20),
    ],
    ['an empty file', new Uint8Array()],
  ])('returns undefined for %s', (_name, data) => {
    expect(imageSize(data)).toBeUndefined();
  });
});
