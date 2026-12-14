import { describe, expect, it } from 'vitest';

import { mapQuality, mapResize, toApiFormat } from '../src/shared.js';

describe('mapQuality', () => {
  it.each([
    ['low', 25],
    ['mid', 50],
    ['high', 80],
    ['max', 100],
    [64, 64],
    ['70', 70],
    [undefined, 80],
    [null, 80],
    ['', 80],
    ['best', 80],
    [150, 100],
    [-5, 0],
    [72.6, 73],
  ])('maps %j to %i', (input, expected) => {
    expect(mapQuality(input)).toBe(expected);
  });
});

describe('mapResize', () => {
  it('crops by default when width and height are both set, like Astro 6+', () => {
    expect(mapResize({ width: 400, height: 300 })).toEqual({
      width: 400,
      height: 300,
      fit: 'cover',
    });
  });

  it('maps CSS object-fit values the way Astro maps them for Sharp', () => {
    expect(mapResize({ width: 4, height: 3, fit: 'contain' }).fit).toBe('inside');
    expect(mapResize({ width: 4, height: 3, fit: 'scale-down' }).fit).toBe('inside');
    expect(mapResize({ width: 4, height: 3, fit: 'none' }).fit).toBe('outside');
    expect(mapResize({ width: 4, height: 3, fit: 'fill' }).fit).toBe('fill');
    expect(mapResize({ width: 4, height: 3, fit: 'cover' }).fit).toBe('cover');
    expect(mapResize({ width: 4, height: 3, fit: 'weird' }).fit).toBe('inside');
  });

  it('passes position only with both dimensions', () => {
    expect(mapResize({ width: 400, height: 300, position: 'left top' })).toEqual({
      width: 400,
      height: 300,
      fit: 'cover',
      position: 'left top',
    });
    expect(mapResize({ width: 400, fit: 'cover', position: 'left top' })).toEqual({
      width: 400,
    });
  });

  it('rounds sizes and drops missing ones', () => {
    expect(mapResize({ width: 399.6 })).toEqual({ width: 400 });
    expect(mapResize({ height: 0 })).toEqual({});
  });
});

describe('toApiFormat', () => {
  it('normalizes Astro formats', () => {
    expect(toApiFormat('jpg')).toBe('jpeg');
    expect(toApiFormat('WEBP')).toBe('webp');
    expect(toApiFormat('avif')).toBe('avif');
    expect(toApiFormat('svg')).toBe('svg');
    expect(toApiFormat('tiff')).toBeUndefined();
    expect(toApiFormat(undefined)).toBeUndefined();
  });
});
