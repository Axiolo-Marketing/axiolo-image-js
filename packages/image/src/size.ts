import { detectFormat } from './format.js';

/** An image's pixel size, read from its header. */
export interface ImageSize {
  /** Width as stored in the file. */
  width: number;
  /** Height as stored in the file. */
  height: number;
  /**
   * True when the file asks viewers to turn it a quarter (JPEG EXIF orientation 5 to 8),
   * so it displays `height` pixels wide. The API resizes the upright image.
   */
  turned: boolean;
}

function u16be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function u16le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function u24le(bytes: Uint8Array, offset: number): number {
  return u16le(bytes, offset) | ((bytes[offset + 2] ?? 0) << 16);
}

function u32be(bytes: Uint8Array, offset: number): number {
  return ((u16be(bytes, offset) << 16) | u16be(bytes, offset + 2)) >>> 0;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/** The orientation tag (1 to 8) in an EXIF APP1 segment, or undefined. */
function exifOrientation(
  bytes: Uint8Array,
  start: number,
  end: number
): number | undefined {
  if (ascii(bytes, start, start + 6) !== 'Exif\0\0') return undefined;
  const tiff = start + 6;
  const order = ascii(bytes, tiff, tiff + 2);
  if (order !== 'II' && order !== 'MM') return undefined;
  const little = order === 'II';
  const u16 = (offset: number) =>
    little ? u16le(bytes, offset) : u16be(bytes, offset);
  const u32 = (offset: number) =>
    little
      ? (u16le(bytes, offset) | (u16le(bytes, offset + 2) << 16)) >>> 0
      : u32be(bytes, offset);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return undefined;
  const entries = u16(ifd);
  for (let index = 0; index < entries; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > end) return undefined;
    // Tag 0x0112 is Orientation, a SHORT stored in the entry's value field
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return undefined;
}

/** SOF markers carry the frame size. C4 (DHT), C8 (JPG) and CC (DAC) don't. */
function isStartOfFrame(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

function jpegSize(bytes: Uint8Array): ImageSize | undefined {
  let offset = 2;
  let orientation: number | undefined;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      // Fill byte before a marker
      offset += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      // Markers without a length: TEM, RSTn, SOI
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    const length = u16be(bytes, offset + 2);
    if (length < 2) return undefined;
    if (marker === 0xe1 && orientation === undefined) {
      orientation = exifOrientation(
        bytes,
        offset + 4,
        Math.min(bytes.length, offset + 2 + length)
      );
    }
    if (isStartOfFrame(marker)) {
      if (offset + 9 > bytes.length) return undefined;
      const height = u16be(bytes, offset + 5);
      const width = u16be(bytes, offset + 7);
      if (width === 0 || height === 0) return undefined;
      return {
        width,
        height,
        turned: orientation !== undefined && orientation >= 5 && orientation <= 8,
      };
    }
    offset += 2 + length;
  }
  return undefined;
}

function pngSize(bytes: Uint8Array): ImageSize | undefined {
  if (bytes.length < 24 || ascii(bytes, 12, 16) !== 'IHDR') return undefined;
  return { width: u32be(bytes, 16), height: u32be(bytes, 20), turned: false };
}

function webpSize(bytes: Uint8Array): ImageSize | undefined {
  const chunk = ascii(bytes, 12, 16);
  if (chunk === 'VP8X' && bytes.length >= 30) {
    return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1, turned: false };
  }
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    // Keyframe start code, then 14-bit width and height
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a)
      return undefined;
    return {
      width: u16le(bytes, 26) & 0x3fff,
      height: u16le(bytes, 28) & 0x3fff,
      turned: false,
    };
  }
  if (chunk === 'VP8L' && bytes.length >= 25) {
    if (bytes[20] !== 0x2f) return undefined;
    const b1 = bytes[21] ?? 0;
    const b2 = bytes[22] ?? 0;
    const b3 = bytes[23] ?? 0;
    const b4 = bytes[24] ?? 0;
    return {
      width: 1 + (((b2 & 0x3f) << 8) | b1),
      height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
      turned: false,
    };
  }
  return undefined;
}

interface Box {
  type: string;
  start: number;
  end: number;
}

/** The ISO BMFF boxes between start and end, each with its payload range. */
function boxes(bytes: Uint8Array, start: number, end: number): Box[] {
  const found: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = u32be(bytes, offset);
    let header = 8;
    if (size === 1) {
      // 64-bit size. Anything past 4 GB isn't an image we read here.
      if (u32be(bytes, offset + 8) !== 0) return found;
      size = u32be(bytes, offset + 12);
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) return found;
    found.push({
      type: ascii(bytes, offset + 4, offset + 8),
      start: offset + header,
      end: offset + size,
    });
    offset += size;
  }
  return found;
}

function child(
  bytes: Uint8Array,
  parent: Box | undefined,
  type: string,
  skip = 0
): Box | undefined {
  if (!parent) return undefined;
  return boxes(bytes, parent.start + skip, parent.end).find((box) => box.type === type);
}

function avifSize(bytes: Uint8Array): ImageSize | undefined {
  // meta is a full box (4 bytes of version and flags before its children)
  const meta = boxes(bytes, 0, bytes.length).find((box) => box.type === 'meta');
  const ipco = child(bytes, child(bytes, meta, 'iprp', 4), 'ipco');
  if (!ipco) return undefined;
  let size: ImageSize | undefined;
  for (const box of boxes(bytes, ipco.start, ipco.end)) {
    if (box.type !== 'ispe' || box.start + 12 > box.end) continue;
    const width = u32be(bytes, box.start + 4);
    const height = u32be(bytes, box.start + 8);
    // Thumbnails and alpha planes have their own ispe. The primary image is the largest.
    if (!size || width * height > size.width * size.height)
      size = { width, height, turned: false };
  }
  return size;
}

/**
 * Read an image's pixel size from its header, without decoding it.
 *
 * Supports JPEG, PNG, WebP and AVIF. Returns undefined for other formats and for
 * headers it can't read.
 */
export function imageSize(bytes: Uint8Array): ImageSize | undefined {
  const format = detectFormat(bytes);
  if (format === 'jpeg') return jpegSize(bytes);
  if (format === 'png') return pngSize(bytes);
  if (format === 'webp') return webpSize(bytes);
  if (format === 'avif') return avifSize(bytes);
  return undefined;
}
