# @axiolo/astro

Astro's `<Image>` and `<Picture>` output, compressed by the [Axiolo API](https://compressor.axiolo.com) instead of Sharp. After the build, the integration also compresses the images Astro copies as they are, such as files in `public/`, without changing their names or formats.

- Resizing, cropping, `fit`, `position`, `quality` and `format` work as they do with Astro's own service.
- Rebuilds don't spend credits again: results are cached by file hash, locally and on the server.
- If the API fails (no key, no credits, the monthly limit, no network), images fall back to Sharp and the build keeps going.
- `astro dev` uses Sharp by default, so local work spends no credits.

Works with Astro 6 and 7.

## Set up

```sh
npm install @axiolo/astro
```

Add the integration:

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import axiolo from '@axiolo/astro';

export default defineConfig({
  integrations: [axiolo()],
});
```

Create an API key at [compressor.axiolo.com/settings](https://compressor.axiolo.com/settings) and put it in `.env` or your CI secrets:

```sh
AXIOLO_API_KEY=your_key
```

The integration reads `AXIOLO_API_KEY` from the environment or from your `.env` files. The key stays in memory: it never goes into Astro's config or your build output.

Then build as usual:

```sh
npx astro build
```

## What happens during a build

1. **Images Astro transforms.** Every `<Image>`, `<Picture>` and `getImage()` call goes to the API through the image service at `@axiolo/astro/service`. The service sends the target format, size, fit, position and quality. Astro caches the results in `node_modules/.astro`, so the next build doesn't ask again.
2. **Files Astro copies as they are.** After the build, the integration looks through the output folder for JPEG, PNG, GIF and SVG files (and PDFs if you turn them on). Files the image service already wrote are skipped. Each of the others gets a lossless pass in its own format, so `hero.jpg` stays `hero.jpg` and every link still works. A file is replaced only when the result is smaller.

The build log shows what each file saved and a total:

```
[@axiolo/astro] Compressing 6 files in the build output
[@axiolo/astro] static-photo.jpg: 333.5 kB -> 47.7 kB, saved 285.7 kB (85.7%)
[@axiolo/astro] Saved 1.2 MB across 4 of 6 files, 2 already compressed.
```

A file the API can't make smaller is left alone and costs nothing. That's normal, not an error.

## Options

All options are optional.

```js
axiolo({
  fallback: 'error',
  pdf: true,
  pdfPreset: 'ebook',
});
```

| Option         | Default                                                 | What it does                                                                     |
| -------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `apiKey`       | `AXIOLO_API_KEY`                                        | API key, if you'd rather pass it in code.                                        |
| `baseUrl`      | `AXIOLO_BASE_URL`, then `https://compressor.axiolo.com` | API origin.                                                                      |
| `concurrency`  | `4`                                                     | Most API requests in flight at once.                                             |
| `retries`      | `3`                                                     | Retries after network errors and 5xx answers.                                    |
| `imageService` | `true`                                                  | Set `false` to keep your own `image.service` and only run the build output pass. |
| `fallback`     | `'sharp'`                                               | `'error'` fails the build when the API fails, instead of using Sharp.            |
| `dev`          | `false`                                                 | `true` uses the API during `astro dev` too.                                      |
| `sweep`        | `true`                                                  | `false` turns off the pass over the build output.                                |
| `pdf`          | `false`                                                 | Include PDFs in the build output pass.                                           |
| `pdfPreset`    | `'prepress'`                                            | PDF preset: `default`, `prepress`, `printer`, `ebook` or `screen`.               |
| `cacheDir`     | `node_modules/.astro/axiolo`                            | Where the local result cache and the manifest of handled files live.             |

## When Sharp is used instead

The service hands an image to Astro's Sharp service when:

- you run `astro dev` and `dev` isn't `true`,
- there's no API key,
- the API answers with an error, including `not_smaller` (after an error that would repeat, like the monthly limit or no network, the rest of the build skips the API),
- the image is animated and the output isn't GIF, since the API converts only the first frame,
- the image sets `background`, which the API doesn't support,
- Astro's SVG rules apply: SVG output from a raster source passes through, and rasterizing an SVG source follows `image.dangerouslyProcessSVG`.

Each reason is logged once per build. With `fallback: 'error'`, API failures stop the build instead. Sharp comes with Astro, so there's nothing extra to install.

## Good to know

- Like Astro 6 and later, an image with both `width` and `height` is cropped to that box by default. `position` picks the crop's focal point.
- `quality` presets map the way Astro's Sharp service maps them: `low` is 25, `mid` 50, `high` 80 and `max` 100. Without a quality, the API uses 80.
- SVG sources with SVG output go through the API's SVG optimizer.
- Metadata is removed, including color profiles, so wide-gamut photos can look slightly less saturated.
- The pass over the build output runs only on `astro build`, and it skips `node_modules` and folders whose names start with a dot.
- In CI, keep `node_modules/.astro` between runs to make builds faster. Without it, each image costs one quick request to the API, with no upload, no credits and no monthly count.

## License

MIT
