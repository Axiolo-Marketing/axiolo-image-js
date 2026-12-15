# @axiolo/next

Serve your Next.js images from your own site, resized for every screen and compressed by the [Axiolo API](https://compressor.axiolo.com) while you build. Visitors load the copies from your host like any other file in `public/`, so your pages keep their images even when the API is down.

## How it works

1. `axiolo-next` runs before `next build`. It finds the images your code names, in `public/` and in imports, and asks the API for each one at several widths in AVIF and WebP.
2. It writes the copies to `public/_axiolo/` and lists them in `axiolo-images.json`.
3. The `Image` component from `createImage` takes the same props as `next/image`. For a prepared image it renders a `<picture>` with AVIF and WebP copies. Any other image goes to `next/image` as before.

## Set up

1. Install the package:

   ```sh
   npm install @axiolo/next
   ```

2. Create an API key at [compressor.axiolo.com/settings](https://compressor.axiolo.com/settings) and set it as `AXIOLO_API_KEY` where your site builds. Only the build step reads the key, so don't give it a `NEXT_PUBLIC_` name.

3. Run `axiolo-next` before Next.js in `package.json`:

   ```json
   {
     "scripts": {
       "dev": "axiolo-next && next dev",
       "build": "axiolo-next && next build"
     }
   }
   ```

   Running it before `next dev` keeps `axiolo-images.json` in place for the import below. Without a key it only uses copies from earlier runs, so it's quick and free on your machine.

4. Make the component once:

   ```ts
   // components/image.ts
   import { createImage } from '@axiolo/next';
   import images from '../axiolo-images.json';

   export default createImage(images);
   ```

5. Use it wherever you used `next/image`:

   ```tsx
   import Image from '@/components/image';
   import hero from '@/assets/hero.jpg';

   export default function Page() {
     return (
       <>
         <Image src={hero} alt="" sizes="100vw" preload placeholder="blur" />
         <Image src="/images/team.jpg" alt="Our team" width={600} height={400} />
       </>
     );
   }
   ```

6. Give the copies a long cache lifetime. Their names change whenever the image or the settings change, so browsers can keep them for a year:

   ```ts
   // next.config.ts
   import type { NextConfig } from 'next';

   const nextConfig: NextConfig = {
     async headers() {
       return [
         {
           source: '/_axiolo/:path*',
           headers: [
             { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
           ],
         },
       ];
     },
   };

   export default nextConfig;
   ```

   With `output: "export"`, set the same header for `/_axiolo/*` on your host instead.

## Commit the copies or make them in each build

Both work. Pick one:

- **Make them in each build.** Add `public/_axiolo/` and `axiolo-images.json` to `.gitignore` and set `AXIOLO_API_KEY` in your CI or hosting platform. Copies the API already made for your account come back from its cache at no cost. The command keeps a local cache in `.next/cache/axiolo`, which Vercel and most Next.js CI setups keep between builds, so repeat builds skip the download too.
- **Commit them.** Your builds then work without the API and without a key, and you run `axiolo-next` with a key when you add or change images.

## Which images get prepared

- Files in `public/` whose name appears in your code or content (`.js`, `.ts`, `.tsx`, `.md`, `.mdx`, `.json`, `.yaml`, `.html` and similar). Pass `--all` to prepare every image in `public/`, for example when the names come from a CMS.
- Imported files, like `import hero from './hero.jpg'`. The component finds them by file name and pixel size, so two imported files with the same name and size look the same to it. The command skips them and tells you to rename one.
- JPEG, PNG, WebP and AVIF files. SVGs, GIFs, animated images and remote images stay with `next/image`.

## What visitors get

- **Widths:** 384, 640, 1080, 1920 and 3840 pixels, plus the image's own width, and never wider than the original. With `sizes` or `fill`, the `srcset` lists every width and the browser picks. With a fixed `width`, it lists the copies closest to 1x and 2x, as `next/image` does.
- **Formats:** browsers that show AVIF get AVIF, and the rest get WebP. AVIF uses a quality 30 lower than WebP by default (45 for the default 75), which looks about the same: in our December 2026 tests it matched WebP 75 on SSIM with files 17 to 26% smaller. When an image's AVIF copies still come out larger than its WebP copies, browsers get WebP only.
- **Preloading:** `preload` (or `priority` before Next.js 16) loads the image eagerly with high priority and adds a preload link for the AVIF copies. Browsers without AVIF skip that link and load the WebP copy.
- **Blur placeholders:** JPEG images keep `placeholder="blur"`. Other images can be transparent and the blur would show through, so they load without one.
- **Layout:** the `<picture>` uses `display: contents`, so the `<img>` behaves like a direct child of your flex or grid container, and `className`, `style` and `fill` work as they do with `next/image`.

The `quality` prop doesn't apply to prepared images. Set `--quality` instead. Images with `unoptimized` or their own `loader` go to `next/image` unchanged.

## When something goes wrong

A failed request never breaks your build. Any image without a full set of copies loads through `next/image`, and the command tells you why.

- Without an API key, the command uses the copies already on disk and makes no new ones.
- After an error that would repeat for every image, like a used-up monthly limit or missing credits, it stops sending images and finishes the run.
- `--strict` makes the command exit with 1 when an image wasn't prepared, if you'd rather fail the build.

## What it costs

The command makes all of an image's copies in one request, with one upload. Each format counts once per image on your plan, for up to six widths, by the work it takes:

| Format        | Compressions per image |
| ------------- | ---------------------- |
| WebP and JPEG | 1                      |
| AVIF and PNG  | 2                      |
| JPEG XL       | 5                      |

With the default AVIF and WebP, a new image costs 3 compressions, so a free account's 1,500 a month covers about 500 images. `--dry-run` counts them before you spend anything. On a paid plan, each compression uses the image's usual credits: 1 up to 1 MB, 2 up to 5 MB and 3 above. A format whose copies all come out less than 5% smaller costs nothing.

After that, copies already on disk need no request, and copies the API made for your account before come from its cache at no cost, so a copy missing from disk downloads again for free. A new width makes the API compress that copy, and its format counts again for that image. To use fewer compressions, make WebP only (`--formats webp`), which costs 1 per image.

The command waits out your plan's per-minute limit, which counts the same way: a free account prepares about 3 images a minute with AVIF and WebP, and a paid plan about 10. The first run on a large site can take a while. Later runs only send new or changed images.

## Options

```
axiolo-next [options]
```

| Option               | Default                         | What it does                                                                                         |
| -------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `--api-key <key>`    | `AXIOLO_API_KEY`                | API key.                                                                                             |
| `--base-url <url>`   | `AXIOLO_BASE_URL`, then the API | API origin.                                                                                          |
| `--widths <list>`    | `384,640,1080,1920,3840`        | Widths to make, each capped at the image's own width.                                                |
| `--formats <list>`   | `avif,webp`                     | Formats from the smallest files to the widest support. The last one must be `webp`, `jpeg` or `png`. |
| `--quality <n>`      | `75`                            | Quality from 0 to 100, like `next/image`.                                                            |
| `--avif-quality <n>` | `--quality` minus 30            | Quality for AVIF copies.                                                                             |
| `--public <dir>`     | `public`                        | Folder Next.js serves at the site root.                                                              |
| `--base-path <path>` | none                            | The `basePath` from your `next.config`, if you set one.                                              |
| `--manifest <file>`  | `axiolo-images.json`            | Where to write the manifest. Import it from the same place.                                          |
| `--all`              | off                             | Prepare every image in the public folder.                                                            |
| `--concurrency <n>`  | `4`                             | Requests in flight at once.                                                                          |
| `--cache-dir <dir>`  | `.next/cache/axiolo`            | Local cache folder.                                                                                  |
| `--strict`           | off                             | Exit with 1 when an image wasn't prepared.                                                           |
| `--dry-run`          | off                             | Count the compressions a run would use, without calling the API or writing files.                    |
| `--json`             | off                             | Print one JSON report.                                                                               |

## Static export

With `output: "export"`, keep `images: { unoptimized: true }` in your config as Next.js requires. Prepared images come from `out/_axiolo/`, and the rest keep their original files.

## From a script

```js
import { createClient } from '@axiolo/image';
import { prepareImages } from '@axiolo/next/prepare';

const result = await prepareImages({ root: process.cwd(), client: createClient() });
console.log(result.totals);
```

## Requirements

Next.js 14.1 or later and React 18.2 or later. Node.js 20 or later for the command.

## License

MIT
