import { describe, expect, it } from 'vitest';

import { detectFormat, isAnimated } from '../src/format.js';
import { bytes, fakeJpeg, fakePng } from './helpers.js';

function gif(frames: number): Uint8Array {
  const parts: number[] = [];
  parts.push(...bytes('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0);
  parts.push(0, 0, 0, 255, 255, 255);
  for (let frame = 0; frame < frames; frame += 1) {
    // Graphic control extension
    parts.push(0x21, 0xf9, 4, 0, 10, 0, 0, 0);
    // Image descriptor, no local color table, then one data sub-block
    parts.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0);
  }
  parts.push(0x3b);
  return new Uint8Array(parts);
}

function webp(animated: boolean): Uint8Array {
  const data = new Uint8Array(30);
  data.set(bytes('RIFF'), 0);
  data.set(bytes('WEBP'), 8);
  data.set(bytes('VP8X'), 12);
  data[20] = animated ? 0x02 : 0x00;
  return data;
}

function ftyp(brand: string, compatible: string[] = []): Uint8Array {
  const size = 16 + compatible.length * 4;
  const data = new Uint8Array(size + 8);
  data[3] = size;
  data.set(bytes('ftyp'), 4);
  data.set(bytes(brand), 8);
  compatible.forEach((name, index) => data.set(bytes(name), 16 + index * 4));
  return data;
}

describe('detectFormat', () => {
  it.each([
    [fakeJpeg(), 'jpeg'],
    [fakePng(), 'png'],
    [gif(1), 'gif'],
    [webp(false), 'webp'],
    [ftyp('avif'), 'avif'],
    [ftyp('mif1', ['avif', 'mif1']), 'avif'],
    [ftyp('heic'), 'heic'],
    [new Uint8Array([0xff, 0x0a, 0, 0]), 'jxl'],
    [bytes('%PDF-1.7\n'), 'pdf'],
    [
      bytes('﻿<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      'svg',
    ],
    [bytes('  <svg viewBox="0 0 1 1"/>'), 'svg'],
  ] as const)('detects %#', (data, expected) => {
    expect(detectFormat(data)).toBe(expected);
  });

  it('returns undefined for other files', () => {
    expect(detectFormat(bytes('hello'))).toBeUndefined();
    expect(detectFormat(new Uint8Array())).toBeUndefined();
    expect(detectFormat(bytes('<html><body></body></html>'))).toBeUndefined();
  });
});

describe('isAnimated', () => {
  it('counts GIF frames', () => {
    expect(isAnimated(gif(1))).toBe(false);
    expect(isAnimated(gif(3))).toBe(true);
  });

  it('reads the WebP animation flag', () => {
    expect(isAnimated(webp(false))).toBe(false);
    expect(isAnimated(webp(true))).toBe(true);
  });

  it('treats AVIF image sequences as animated', () => {
    expect(isAnimated(ftyp('avis'))).toBe(true);
    expect(isAnimated(ftyp('avif'))).toBe(false);
  });

  it('is false for still formats and truncated files', () => {
    expect(isAnimated(fakeJpeg())).toBe(false);
    expect(isAnimated(gif(2).slice(0, 12))).toBe(false);
  });
});
