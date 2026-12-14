/** File formats detectFormat can recognize. */
export type DetectedFormat =
  'jpeg' | 'png' | 'gif' | 'webp' | 'avif' | 'heic' | 'jxl' | 'svg' | 'pdf';

const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'mif1',
  'msf1',
]);
const JXL_CONTAINER = [
  0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a,
];

function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? -1;
}

function startsWith(bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  return prefix.every((value, index) => byteAt(bytes, offset + index) === value);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let text = '';
  for (let index = start; index < end && index < bytes.length; index += 1) {
    text += String.fromCharCode(byteAt(bytes, index));
  }
  return text;
}

/** Read the major and compatible brands of an ISO BMFF (AVIF, HEIC) ftyp box. */
function ftypBrands(bytes: Uint8Array): string[] {
  if (ascii(bytes, 4, 8) !== 'ftyp') return [];
  const boxSize =
    ((byteAt(bytes, 0) << 24) |
      (byteAt(bytes, 1) << 16) |
      (byteAt(bytes, 2) << 8) |
      byteAt(bytes, 3)) >>>
    0;
  const end = Math.min(boxSize || 32, bytes.length, 256);
  const brands = [ascii(bytes, 8, 12)];
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    brands.push(ascii(bytes, offset, offset + 4));
  }
  return brands;
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, 4096))
    .replace(/^﻿/, '')
    .trimStart();
  return head.startsWith('<') && /<svg[\s>]/i.test(head);
}

/**
 * Detect a file's format from its first bytes, like the server does.
 *
 * Returns undefined for formats the API doesn't accept.
 */
export function detectFormat(bytes: Uint8Array): DetectedFormat | undefined {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'png';
  if (ascii(bytes, 0, 4) === 'GIF8') return 'gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (ascii(bytes, 0, 5) === '%PDF-') return 'pdf';
  if (startsWith(bytes, [0xff, 0x0a]) || startsWith(bytes, JXL_CONTAINER)) return 'jxl';
  const brands = ftypBrands(bytes);
  if (brands.length > 0) {
    const [major] = brands;
    if (major === 'avif' || major === 'avis') return 'avif';
    if (brands.includes('avif') || brands.includes('avis')) return 'avif';
    if (major !== undefined && HEIF_BRANDS.has(major)) return 'heic';
  }
  if (looksLikeSvg(bytes)) return 'svg';
  return undefined;
}

/** Skip GIF data sub-blocks starting at `offset` and return the offset after them. */
function skipSubBlocks(bytes: Uint8Array, offset: number): number {
  let position = offset;
  while (position < bytes.length) {
    const size = byteAt(bytes, position);
    position += 1;
    if (size <= 0) break;
    position += size;
  }
  return position;
}

/** Count GIF frames, stopping early once `stopAt` frames are found. */
function gifFrameCount(bytes: Uint8Array, stopAt: number): number {
  if (bytes.length < 13) return 0;
  let position = 13;
  const screenFlags = byteAt(bytes, 10);
  if (screenFlags & 0x80) position += 3 * (1 << ((screenFlags & 0x07) + 1));
  let frames = 0;
  while (position < bytes.length) {
    const block = byteAt(bytes, position);
    if (block === 0x21) {
      // Extension: introducer, label, then data sub-blocks
      position = skipSubBlocks(bytes, position + 2);
    } else if (block === 0x2c) {
      frames += 1;
      if (frames >= stopAt) return frames;
      const imageFlags = byteAt(bytes, position + 9);
      position += 10;
      if (imageFlags & 0x80) position += 3 * (1 << ((imageFlags & 0x07) + 1));
      // LZW minimum code size, then the image data sub-blocks
      position = skipSubBlocks(bytes, position + 1);
    } else {
      // Trailer (0x3b) or something unexpected
      break;
    }
  }
  return frames;
}

/**
 * True for animated GIF, WebP and AVIF files.
 *
 * The API converts only the first frame of an animation to another format, so callers
 * that need every frame can check this first.
 */
export function isAnimated(bytes: Uint8Array): boolean {
  const format = detectFormat(bytes);
  if (format === 'gif') return gifFrameCount(bytes, 2) > 1;
  if (format === 'webp') {
    // Extended WebP: the VP8X chunk's flags byte has the animation bit (0x02)
    return ascii(bytes, 12, 16) === 'VP8X' && (byteAt(bytes, 20) & 0x02) !== 0;
  }
  if (format === 'avif') return ascii(bytes, 8, 12) === 'avis';
  return false;
}
