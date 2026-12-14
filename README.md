# Axiolo image packages for JavaScript

Smaller images and PDFs on your site without changing how you build it. These packages connect Astro, Next.js and any static site build to the Axiolo compression API at [compressor.axiolo.com](https://compressor.axiolo.com).

| Package                                 | What you get                                                                               | Use it when                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------- |
| [`@axiolo/image`](packages/image)       | An API client that compresses images and PDFs                                              | You write your own build scripts or tools |
| [`@axiolo/astro`](packages/astro)       | An Astro image service and a build step that compresses the files Astro copies as they are | Your site uses Astro                      |
| [`@axiolo/next`](packages/next)         | A build step and an Image component that serve resized AVIF and WebP copies from your site | Your site uses Next.js                    |
| [`@axiolo/optimize`](packages/optimize) | A command that compresses every image (and PDF) in a build folder, in place                | Any static site, CI jobs and AI agents    |

## How they fit together

Every package works at build time. Your build sends each image to the API once and writes the result into your site, so visitors load your images from your own host and your pages never wait on the API.

`@axiolo/astro` does this for Astro's `<Image>` and `<Picture>`, `@axiolo/next` makes resized AVIF and WebP copies for an Image component that takes `next/image`'s props, and `@axiolo/optimize` compresses any folder of files in place. All of them use the client in `@axiolo/image`. The client sends a SHA-256 hash of the file before uploading it, so an image the API has already seen comes back without an upload. Cache checks and cache hits cost no credits, and a local cache lets the next build skip the network for files it has already handled.

```
Astro build    -> @axiolo/astro    -> @axiolo/image client -> API
next build     -> @axiolo/next     -> @axiolo/image client -> API
any folder     -> @axiolo/optimize -> @axiolo/image client -> API
```

## Before you start

- Node.js 20 or later. Astro and Next.js have their own minimums, which can be higher.
- An API key. Create one at [compressor.axiolo.com/settings](https://compressor.axiolo.com/settings) and set it as `AXIOLO_API_KEY` where your site builds.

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

Next.js, with `"build": "axiolo-next && next build"` in `package.json`:

```ts
// components/image.ts
import { createImage } from '@axiolo/next';
import images from '../axiolo-images.json';

export default createImage(images);
```

Then import `Image` from `@/components/image` instead of `next/image`.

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
- **Your site keeps working when the API doesn't.** An image the API couldn't handle stays as it was, or loads through `next/image` with `@axiolo/next`, and the build finishes.
- **Metadata is removed by default.** That includes EXIF data and color profiles, so wide-gamut photos can look slightly less saturated. Pass `stripMetadata: false` to `client.compress` to keep it.
- **Errors have codes.** Every failure is an `AxioloError` with a `code` such as `insufficient_credits` or `monthly_limit_exceeded`. The [`@axiolo/image` README](packages/image#errors) lists them all.

## What you pay for

You pay once for each image and settings combination, the first time the API compresses it. After that, builds reuse the stored result.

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
