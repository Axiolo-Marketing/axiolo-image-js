# Axiolo image packages for JavaScript

Smaller images and PDFs on your site without changing how you build it. These packages connect Astro, Next.js and any static site build to the Axiolo compression API at [compressor.axiolo.com](https://compressor.axiolo.com).

| Package                                 | What you get                                                                               | Use it when                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------- |
| [`@axiolo/image`](packages/image)       | An API client that compresses images and PDFs, plus helpers that build image URLs          | You write your own build scripts or tools |
| [`@axiolo/astro`](packages/astro)       | An Astro image service and a build step that compresses the files Astro copies as they are | Your site uses Astro                      |
| [`@axiolo/next`](packages/next)         | A `next/image` loader that serves images the API optimizes on request                      | Your site uses Next.js                    |
| [`@axiolo/optimize`](packages/optimize) | A command that compresses every image (and PDF) in a build folder, in place                | Any static site, CI jobs and AI agents    |

## How they fit together

There are two ways to get optimized images, and the packages cover both.

**At build time.** Your build sends each image to the API once and writes the result into your output folder. `@axiolo/astro` does this for Astro's `<Image>` and `<Picture>`, and `@axiolo/optimize` does it for any folder of files. Both use the client in `@axiolo/image`. The client sends a SHA-256 hash of the file before uploading it, so an image the API has already seen comes back without an upload. Cache checks and cache hits cost no credits. A local cache inside `node_modules` lets the next build skip the network for files it has already handled.

**At request time.** `@axiolo/next` points every `next/image` URL at the API's transform endpoint. The API fetches your original image, optimizes it for the requested width and the browser's formats, and caches it. Nothing runs during your build. This works with `output: "export"`, where Next.js has no image server of its own.

```
build time     Astro build  -> @axiolo/astro    -> @axiolo/image client -> API
               any folder   -> @axiolo/optimize -> @axiolo/image client -> API
request time   browser -> transform URL from @axiolo/next -> API -> optimized image
```

If you use Next.js and want files compressed at build time instead, run `@axiolo/optimize` on the `out/` folder after `next build`.

## Before you start

- Node.js 20 or later. Astro and Next.js have their own minimums, which can be higher.
- An API key for build-time compression. Create one at [compressor.axiolo.com/settings](https://compressor.axiolo.com/settings) and set it as `AXIOLO_API_KEY`.
- An image key for transform URLs (`@axiolo/next`). Image keys are public, so they're safe in browser code. Signed URLs also need the key's signing secret, which must stay on your server.

## Quick start

Astro:

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import axiolo from '@axiolo/astro';

export default defineConfig({
  integrations: [axiolo()],
});
```

Next.js:

```ts
// axiolo-loader.ts
import { createLoader } from '@axiolo/next';

export default createLoader({
  key: process.env.NEXT_PUBLIC_AXIOLO_IMAGE_KEY,
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
});
```

```ts
// next.config.ts
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  images: { loader: 'custom', loaderFile: './axiolo-loader.ts' },
};

export default nextConfig;
```

Any build folder:

```sh
AXIOLO_API_KEY=your_key npx @axiolo/optimize dist/
```

Your own script:

```js
import { readFile, writeFile } from 'node:fs/promises';
import { createClient } from '@axiolo/image';

const client = createClient();
const result = await client.compress(await readFile('hero.png'), {
  format: 'webp',
  width: 1200,
});
await writeFile('hero.webp', result.data);
```

Each package README covers its options in full.

## Things every package has in common

- **Files never get bigger.** The API only returns a file that's at least 1% smaller than the original. When it can't do that, you get a `not_smaller` answer, no credits are charged, and the build tools leave the file as it is.
- **Same-format passes keep your links working.** The Astro build step and `@axiolo/optimize` keep each file's name and format: a JPEG stays a JPEG and a PNG stays a PNG.
- **Metadata is removed by default.** That includes EXIF data and color profiles, so wide-gamut photos can look slightly less saturated. Pass `stripMetadata: false` to `client.compress` to keep it.
- **Errors have codes.** Every failure is an `AxioloError` with a `code` such as `insufficient_credits` or `monthly_limit_exceeded`. The [`@axiolo/image` README](packages/image#errors) lists them all.

## What you pay for

You pay once for each image and settings combination, the first time the API compresses it. After that, builds and page requests reuse the stored result.

- **Repeat builds are free.** Cache checks and cache hits cost no credits and don't count toward the monthly limit, on your machine and in CI.
- **A change makes a new result.** A new image, or new settings for it (width, height, quality, format or crop), costs credits the first time.
- **Results last 30 days after their last use.** A site you build at least once a month doesn't pay twice for the same image.
- **Updates to the API's compression cost you nothing.** After an update, your builds keep getting your current files right away (`cache: "STALE"`) while the API compresses each image again in the background, without credits and outside your limits. A later build gets the improved file. The API redoes up to your per-minute limit each minute, so a large site picks up the improved files over a few builds.
- **Small savings are free.** A file the API makes less than 5% smaller costs no credits and doesn't count toward the monthly limit. You still get the smaller file.
- **Images that can't get smaller are remembered.** The next build gets the same `not_smaller` answer without another compression, and that answer costs no credits or monthly count either.

## Development

This is an npm workspace. Each package lives in `packages/` and builds with `tsc` to `dist/`.

```sh
npm install
npm run build       # compile every package to dist/ with type declarations
npm test            # run the Vitest suite against the TypeScript sources
npm run lint        # oxlint, then a Prettier check
npm run typecheck   # type check sources and tests
npm run format      # format everything with Prettier
```

Tests stub `fetch`, so they never call the real API.

## License

[MIT](LICENSE)
