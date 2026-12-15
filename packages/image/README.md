# @axiolo/image

Compress images and PDFs with the [Axiolo API](https://compressor.axiolo.com) from Node.js. It has no runtime dependencies.

- `client.compress()` converts, resizes and compresses an image to WebP, AVIF, JPEG, PNG, JPEG XL, GIF or SVG.
- `client.compressVariants()` makes copies of one image at several widths and formats with one upload, for responsive images.
- `client.compressPdf()` compresses a PDF with one of five presets.

The Astro integration ([`@axiolo/astro`](../astro)), the Next.js build step ([`@axiolo/next`](../next)) and the command line tool ([`@axiolo/optimize`](../optimize)) are built on this package.

## Set up

```sh
npm install @axiolo/image
```

Create an API key at [compressor.axiolo.com/settings](https://compressor.axiolo.com/settings) and set it in your environment:

```sh
export AXIOLO_API_KEY=your_key
```

Node.js 20 or later is required.

## Compress an image

```js
import { readFile, writeFile } from 'node:fs/promises';
import { createClient } from '@axiolo/image';

const client = createClient();

const input = await readFile('photos/hero.jpg');
const result = await client.compress(input, {
  format: 'webp',
  quality: 80,
  width: 1600,
});

await writeFile('dist/hero.webp', result.data);
console.log(
  `${result.originalSize} -> ${result.compressedSize} bytes (${result.cache})`
);
```

### Client options

`createClient(options)` takes these options. All of them are optional.

| Option             | Default                                                 | What it does                                                             |
| ------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------ |
| `apiKey`           | `AXIOLO_API_KEY`                                        | Sent as the `X-API-Key` header.                                          |
| `baseUrl`          | `AXIOLO_BASE_URL`, then `https://compressor.axiolo.com` | API origin.                                                              |
| `concurrency`      | `4`                                                     | Most requests in flight at once for this client, status checks included. |
| `retries`          | `3`                                                     | Retries after a network error or a 500, 502, 503 or 504 answer.          |
| `cacheDir`         | none                                                    | Folder for a local result cache. See [Local cache](#local-cache).        |
| `fetch`            | global `fetch`                                          | Your own `fetch`, for proxies or tests.                                  |
| `pollIntervalMs`   | `2000`                                                  | Wait between status checks while the server is still working.            |
| `requestTimeoutMs` | `120000`                                                | Time limit for one HTTP request.                                         |
| `maxWaitMs`        | `600000`                                                | Time limit for one queued compression.                                   |

Create one client and share it. The concurrency limit applies per client.

### Compress options

| Option          | Default       | What it does                                                                                                               |
| --------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `format`        | required      | `auto`, `webp`, `avif`, `jpeg`, `png`, `jxl`, `gif` or `svg`. With `auto` the server tries several and picks by file size. |
| `quality`       | `80`          | 0 to 100. Lossless passes ignore it.                                                                                       |
| `lossless`      | `false`       | Lossless JPEG, PNG and GIF output.                                                                                         |
| `stripMetadata` | `true`        | Removes EXIF data and other metadata. Color profiles go too, so wide-gamut photos can look less saturated.                 |
| `width`         | none          | Target width in pixels. Images are never enlarged, so a larger target keeps the original size.                             |
| `height`        | none          | Target height in pixels.                                                                                                   |
| `fit`           | `inside`      | With both `width` and `height`: `inside`, `contain`, `cover`, `fill` or `outside`, as in Sharp.                            |
| `position`      | `center`      | Crop position for `cover`, as CSS `object-position`: `"center"`, `"left top"`, `"25% 75%"`.                                |
| `filename`      | `image.<ext>` | File name sent with the upload.                                                                                            |

`svg` output needs SVG input, and `gif` output needs GIF input. Converting an animated GIF to another format keeps only the first frame.

### Result

| Field             | What it holds                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `data`            | The compressed file as a `Uint8Array`.                                                                |
| `format`          | The output format, like `webp`.                                                                       |
| `cache`           | `HIT`, `MISS` or `STALE` from the server, `BYPASS` if it couldn't cache, `LOCAL` for the local cache. |
| `originalSize`    | Input size in bytes.                                                                                  |
| `compressedSize`  | Output size in bytes.                                                                                 |
| `width`, `height` | Output dimensions, when the server reports them.                                                      |
| `formatReason`    | Why `auto` picked this format.                                                                        |

## How a request works

1. The client hashes the file with SHA-256 and asks `POST /api/imagecompress/sync` for a cached result with that hash and those options. Nothing is uploaded yet.
2. A cache hit comes back right away. Cache checks and cache hits cost no credits and don't count toward the monthly limit. An image the API couldn't make smaller is remembered the same way, so the check answers `not_smaller` without an upload.
   After an update to the API's compression, the check can answer `404` so the client uploads the file, and the API returns your current result (`cache: "STALE"`) while it compresses the upload again in the background for free. The local cache doesn't keep `STALE` results, so a later build gets the improved file.
3. On a miss, the client uploads the file.
4. If the server is still working after about 45 seconds, it answers `202` with a task ID. The client checks `GET /api/imagecompress/status/{task_id}` every 2 seconds, and once the task is done it sends the same upload again. The server returns the finished file without charging twice.

Errors are handled like this:

- A network error or a `500`, `502`, `503` or `504` is retried with exponential backoff and jitter: about 0.5, 1 and 2 seconds plus up to half a second.
- A `429` with a `Retry-After` header is the per-minute limit. The client waits that long and tries again, up to five times. These waits don't count against `retries`.
- A `429` without `Retry-After` is the monthly limit. The client throws `monthly_limit_exceeded` right away.

## Local cache

Set `cacheDir` and the client stores every result on disk, keyed by the input's SHA-256 and the options. A repeat call returns the stored file with `cache: "LOCAL"` and doesn't touch the network, so it works without an API key too.

```js
const client = createClient({ cacheDir: 'node_modules/.cache/my-build' });
```

## Make copies at several widths

Responsive images need each picture at several widths. `compressVariants` asks the API for all of them in one request, then you download each copy with `compress`, which the API answers from its cache for free.

```js
const sets = [
  { format: 'avif', quality: 45, widths: [640, 1080, null] },
  { format: 'webp', quality: 75, widths: [640, 1080, null] },
];
const { copies, compressions } = await client.compressVariants(input, { sets });

for (const copy of copies.filter((copy) => copy.status === 'ready')) {
  const { data } = await client.compress(input, {
    format: copy.format,
    quality: copy.quality,
    width: copy.width ?? undefined,
  });
  await writeFile(`hero-${copy.width ?? 'full'}.${copy.format}`, data);
}
```

A width of `null` is the image's own size, and images are never enlarged. Each copy comes back with a `status`: `ready`, `not_smaller` when the image is already as small as that copy gets, or `failed` with an `error`.

Each format counts once per image toward your plan's limits, for up to six widths: 1 compression for WebP and JPEG, 2 for AVIF and PNG and 5 for JPEG XL (`COPY_SET_UNITS`). Longer width lists are split into sets of six, and each set counts. A format whose copies the API made before costs nothing, and `compressions` says what the call counted.

Like `compress`, it checks by hash before uploading, waits while the API is still working and answers from the local cache when every copy is in it.

## Compress a PDF

```js
const pdf = await client.compressPdf(await readFile('guide.pdf'), { preset: 'ebook' });
await writeFile('guide.min.pdf', pdf.data);
```

| Preset     | What it's for                                                       |
| ---------- | ------------------------------------------------------------------- |
| `default`  | Ghostscript's general-purpose settings                              |
| `prepress` | Print quality that keeps color profiles, 300 dpi. The default here. |
| `printer`  | Print quality, 300 dpi                                              |
| `ebook`    | Reading on screens, 150 dpi                                         |
| `screen`   | Low resolution for screens, 72 dpi                                  |

The result has `data`, `originalSize`, `compressedSize`, `formFieldsKept`, `presetUsed` and `imagesDownsampled`. PDFs with form fields only get a lossless pass, so their fields keep working, and `formFieldsKept` is `true`. Scanned PDFs can come back from a stronger preset than the one you asked for. `presetUsed` tells you which one.

## Errors

Every failure is an `AxioloError` with a `code` and, when there was a response, a `status`.

```js
import { isAxioloError } from '@axiolo/image';

try {
  await client.compress(input, { format: 'png', lossless: true });
} catch (error) {
  if (isAxioloError(error) && error.code === 'not_smaller') {
    // Keep the original: it's already as small as it gets
  } else {
    throw error;
  }
}
```

| Code                     | What happened                                                       | What to do                                                         |
| ------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `not_smaller`            | No setting made the file at least 1% smaller. No credits were used. | Keep the original. This is normal.                                 |
| `compression_failed`     | The server couldn't process the file.                               | Check the file. `error.message` has the server's reason.           |
| `insufficient_credits`   | The account needs more credits.                                     | `error.creditsRequired` and `error.creditsAvailable` say how many. |
| `monthly_limit_exceeded` | The monthly compression limit was reached.                          | Try again next month, or upgrade the plan.                         |
| `rate_limited`           | The per-minute limit was still hit after five waits.                | Lower `concurrency`.                                               |
| `unauthorized`           | The server rejected the API key.                                    | Check the key in Settings.                                         |
| `invalid_request`        | The server rejected the request or the file (400, 413, 415).        | `error.message` has the server's reason.                           |
| `missing_api_key`        | No key was configured, so nothing was sent.                         | Set `AXIOLO_API_KEY` or pass `apiKey`.                             |
| `timeout`                | A queued compression didn't finish within `maxWaitMs`.              | Try again later.                                                   |
| `network`                | The server couldn't be reached after the retries.                   | Check your connection and `baseUrl`.                               |
| `server`                 | The server kept answering with a 5xx status.                        | Try again later.                                                   |

## Compressing build folders

The helpers that `@axiolo/astro` and `@axiolo/optimize` use are exported too:

- `findFiles(dirs, { pdf })` lists JPEG, PNG, GIF and SVG files (and PDFs), skipping `node_modules` and folders whose names start with a dot.
- `optimizeFiles(client, paths, options)` runs a lossless same-format pass on each file and replaces it only when the result is smaller. It stops sending files after an error that would repeat, like a monthly limit.
- `OutputManifest` remembers the hashes of files that were already handled, so the next run skips them.
- `imageSize(bytes)` reads the width and height of a JPEG, PNG, WebP or AVIF file from its header, without decoding it. `turned` is true for a JPEG that EXIF rotates a quarter turn.

## License

MIT
