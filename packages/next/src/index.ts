/**
 * Serve your Next.js images from your own site, compressed by the Axiolo API at build
 * time. Run `axiolo-next` before `next build`, then render images with the component
 * createImage returns.
 *
 * This module runs in the browser too. The build step is in `@axiolo/next/prepare`.
 *
 * @module
 */
export { createImage } from './image.js';
export type { ImageComponent } from './image.js';
export {
  EXTENSIONS,
  FALLBACK_FORMATS,
  findImage,
  MANIFEST_VERSION,
  MIME_TYPES,
  pickWidth,
  readManifest,
  staticImageKey,
  VARIANT_FORMATS,
  variantUrl,
} from './manifest.js';
export type {
  ImageManifest,
  ImageSource,
  ManifestImage,
  ManifestInput,
  StaticImageData,
  VariantFormat,
} from './manifest.js';
