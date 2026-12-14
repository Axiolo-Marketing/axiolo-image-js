/**
 * The image manifest that `axiolo-next` writes and the Image component reads.
 *
 * This module runs in the browser too, so it has no Node imports.
 *
 * @module
 */

/** Formats the build step can make. */
export type VariantFormat = 'avif' | 'jxl' | 'webp' | 'jpeg' | 'png';

/** Every format the build step can make, from the smallest files to the widest support. */
export const VARIANT_FORMATS: readonly VariantFormat[] = [
  'avif',
  'jxl',
  'webp',
  'jpeg',
  'png',
];

/** Formats every current browser shows, so one of them must be the `<img>` fallback. */
export const FALLBACK_FORMATS: readonly VariantFormat[] = ['webp', 'jpeg', 'png'];

/** File extension for each format. */
export const EXTENSIONS: Readonly<Record<VariantFormat, string>> = {
  avif: 'avif',
  jxl: 'jxl',
  webp: 'webp',
  jpeg: 'jpg',
  png: 'png',
};

/** MIME type for each format, for `<source type>`. */
export const MIME_TYPES: Readonly<Record<VariantFormat, string>> = {
  avif: 'image/avif',
  jxl: 'image/jxl',
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  png: 'image/png',
};

/** The manifest version this package writes and reads. */
export const MANIFEST_VERSION = 1;

/** One prepared image. */
export interface ManifestImage {
  /** Where the image's files start. Each file is `${path}-${width}.${extension}`. */
  path: string;
  /** Widths made in each format, smallest first. */
  formats: Partial<Record<VariantFormat, number[]>>;
  /** True for JPEG sources. They can't be transparent, so a blur placeholder can stay behind them. */
  opaque?: boolean | undefined;
}

/** What `axiolo-next` writes to axiolo-images.json. */
export interface ImageManifest {
  version: number;
  /** Formats from the smallest files to the widest support. The last one is the `<img>` fallback. */
  formats: VariantFormat[];
  /**
   * Prepared images. Files in the public folder are keyed by their URL path, like
   * `/images/team.jpg`. Imported files are keyed by name and size, like `hero.jpg@1200x800`.
   */
  images: Record<string, ManifestImage>;
}

/**
 * The manifest as a JSON import types it, where strings aren't narrowed to formats.
 * createImage accepts this, so `import images from './axiolo-images.json'` type checks.
 */
export interface ManifestInput {
  version: number;
  formats: readonly string[];
  images: Readonly<
    Record<
      string,
      {
        path: string;
        formats: Readonly<Record<string, readonly number[] | undefined>>;
        opaque?: boolean | undefined;
      }
    >
  >;
}

/** What Next.js gives for an imported image file. */
export interface StaticImageData {
  src: string;
  width: number;
  height: number;
}

/** An `<Image src>` value: a URL path, an imported image or a module holding one. */
export type ImageSource = string | StaticImageData | { default: StaticImageData };

/** Manifest key for an imported file, like `hero.jpg@1200x800`. */
export function staticImageKey(
  fileName: string,
  width: number,
  height: number
): string {
  return `${fileName}@${width}x${height}`;
}

/** URL of one prepared file. */
export function variantUrl(
  image: ManifestImage,
  format: VariantFormat,
  width: number
): string {
  return `${image.path}-${width}.${EXTENSIONS[format]}`;
}

/** The smallest width at least `wanted`, or the largest when none is. */
export function pickWidth(
  widths: readonly number[],
  wanted: number
): number | undefined {
  return widths.find((width) => width >= wanted) ?? widths.at(-1);
}

/**
 * File names Next.js could have come from, for a built asset path.
 *
 * Next.js names imported files `[name].[hash].[ext]` (webpack uses 8 hex characters,
 * Turbopack a longer base-36 hash), so the hash is taken out first. The name as is
 * comes second, for builds that don't add one.
 */
function sourceFileNames(src: string): string[] {
  const path = src.split(/[?#]/, 1)[0] ?? '';
  const fileName = path.slice(path.lastIndexOf('/') + 1);
  const hashed = /^(.+)\.[A-Za-z0-9_-]{6,}(\.[A-Za-z0-9]+)$/.exec(fileName);
  return hashed ? [`${hashed[1]}${hashed[2]}`, fileName] : [fileName];
}

function decodePath(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/** Find the prepared image for an `<Image src>`, or undefined when there's none. */
export function findImage(
  manifest: ImageManifest,
  src: ImageSource
): ManifestImage | undefined {
  if (typeof src === 'string') {
    if (!src.startsWith('/') || src.startsWith('//')) return undefined;
    const path = src.split(/[?#]/, 1)[0] ?? src;
    return manifest.images[path] ?? manifest.images[decodePath(path)];
  }
  const data = 'default' in src ? src.default : src;
  if (!data || typeof data.src !== 'string') return undefined;
  for (const fileName of sourceFileNames(data.src)) {
    const image = manifest.images[staticImageKey(fileName, data.width, data.height)];
    if (image) return image;
  }
  return undefined;
}

/** Check a manifest's shape and narrow its formats. Throws when it isn't one this package wrote. */
export function readManifest(input: ManifestInput): ImageManifest {
  if (input.version !== MANIFEST_VERSION) {
    throw new Error(
      `axiolo-images.json has version ${String(input.version)}, and this @axiolo/next reads version ${MANIFEST_VERSION}. Run axiolo-next again.`
    );
  }
  const formats = input.formats.filter((format): format is VariantFormat =>
    (VARIANT_FORMATS as readonly string[]).includes(format)
  );
  return {
    version: input.version,
    formats,
    images: input.images as ImageManifest['images'],
  };
}
