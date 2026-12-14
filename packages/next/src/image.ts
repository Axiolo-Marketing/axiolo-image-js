import NextImageModule, { getImageProps } from 'next/image';
import type { ImageProps } from 'next/image';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import * as ReactDOM from 'react-dom';

import {
  findImage,
  MIME_TYPES,
  pickWidth,
  readManifest,
  variantUrl,
} from './manifest.js';
import type {
  ImageManifest,
  ImageSource,
  ManifestImage,
  ManifestInput,
  VariantFormat,
} from './manifest.js';

type NextImageComponent = (typeof NextImageModule)['default'];

/**
 * next/image's component. Next.js bundlers hand over the component itself, while plain
 * Node.js ESM (tests, some tools) hands over the CommonJS exports object around it.
 */
const NextImage: NextImageComponent = (() => {
  const imported = NextImageModule as unknown as { default?: NextImageComponent };
  return 'default' in imported && imported.default
    ? imported.default
    : (imported as unknown as NextImageComponent);
})();

type Preload = (
  href: string,
  options: {
    as: 'image';
    imageSrcSet?: string | undefined;
    imageSizes?: string | undefined;
    fetchPriority?: 'high' | undefined;
    type?: string | undefined;
  }
) => void;

/** React 19's preload. React 18, which the pages router can use, doesn't have it. */
const preload = (ReactDOM as unknown as { preload?: Preload }).preload;

/** The Image component createImage makes. It takes next/image's props. */
export type ImageComponent = (props: ImageProps) => ReactElement;

interface Candidates {
  srcSet: string;
  src: string;
}

/**
 * srcset and src for one format. With `sizes`, every width goes in with a `w`
 * descriptor. For a fixed width, it's the copies nearest 1x and 2x, as next/image does.
 */
function candidates(
  image: ManifestImage,
  format: VariantFormat,
  displayWidth: number | undefined
): Candidates {
  const widths = image.formats[format] ?? [];
  if (displayWidth === undefined) {
    return {
      srcSet: widths
        .map((width) => `${variantUrl(image, format, width)} ${width}w`)
        .join(', '),
      src: variantUrl(image, format, widths.at(-1) ?? 0),
    };
  }
  const picks = [
    ...new Set(
      [displayWidth, displayWidth * 2].map((width) => pickWidth(widths, width) ?? 0)
    ),
  ];
  return {
    srcSet: picks
      .map((width, index) => `${variantUrl(image, format, width)} ${index + 1}x`)
      .join(', '),
    src: variantUrl(image, format, picks.at(-1) ?? 0),
  };
}

function renderPicture(
  manifest: ImageManifest,
  image: ManifestImage,
  props: ImageProps
): ReactElement | undefined {
  const formats = manifest.formats.filter(
    (format) => (image.formats[format]?.length ?? 0) > 0
  );
  const fallback = formats.at(-1);
  if (!fallback || fallback !== manifest.formats.at(-1)) return undefined;

  // Transparent images would show a blur placeholder through them, and getImageProps
  // never takes it away, so only JPEG copies keep one. Next.js skips the loader when
  // `unoptimized` is set, and the copies are already optimized.
  const { props: img } = getImageProps({
    ...props,
    unoptimized: true,
    placeholder: image.opaque ? props.placeholder : 'empty',
  });
  const sizes = props.sizes ?? (img.width === undefined ? '100vw' : undefined);
  const displayWidth = sizes === undefined ? img.width : undefined;
  const preloading = props.priority === true || props.preload === true;

  if (preloading && preload) {
    const best = formats[0] as VariantFormat;
    const { srcSet, src } = candidates(image, best, displayWidth);
    preload(src, {
      as: 'image',
      imageSrcSet: srcSet,
      imageSizes: sizes,
      fetchPriority: 'high',
      // Browsers that can't show this format skip the preload and load the fallback
      type: formats.length > 1 ? MIME_TYPES[best] : undefined,
    });
  }

  const fallbackCandidates = candidates(image, fallback, displayWidth);
  const imgElement = createElement('img', {
    ...img,
    src: props.overrideSrc || fallbackCandidates.src,
    srcSet: fallbackCandidates.srcSet,
    sizes,
    fetchPriority: img.fetchPriority ?? (preloading ? 'high' : undefined),
    onLoad: props.onLoad,
  });
  if (formats.length === 1) return imgElement;
  const sources = formats.slice(0, -1).map((format) =>
    createElement('source', {
      key: format,
      type: MIME_TYPES[format],
      srcSet: candidates(image, format, displayWidth).srcSet,
      sizes,
    })
  );
  // display: contents keeps the img a direct child for flex and grid layouts
  return createElement(
    'picture',
    { style: { display: 'contents' } },
    ...sources,
    imgElement
  );
}

/**
 * Make an Image component that serves the copies `axiolo-next` prepared.
 *
 * It takes next/image's props. For an image in the manifest it renders a `<picture>`
 * with a `<source>` per format and an `<img>` in the fallback format, all served from
 * your own site. Any other image, and any with `unoptimized` or its own `loader`, goes
 * to next/image unchanged.
 *
 * @param manifest The parsed axiolo-images.json, for example from
 *   `import images from './axiolo-images.json'`.
 */
export function createImage(manifest: ManifestInput): ImageComponent {
  const checked = readManifest(manifest);
  function Image(props: ImageProps): ReactElement {
    const image =
      props.unoptimized || props.loader
        ? undefined
        : findImage(checked, props.src as ImageSource);
    return (
      (image && renderPicture(checked, image, props)) ?? createElement(NextImage, props)
    );
  }
  return Image;
}
