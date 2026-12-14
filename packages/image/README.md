# @axiolo/image

Compress images and PDFs with the [Axiolo API](https://compressor.axiolo.com) from Node.js, and build image URLs that the API optimizes on request. It has no runtime dependencies.

- `client.compress()` converts, resizes and compresses an image to WebP, AVIF, JPEG, PNG, JPEG XL, GIF or SVG.
- `client.compressPdf()` compresses a PDF with one of five presets.
- `imageUrl()` from `@axiolo/image/url` builds transform URLs, and it's safe in browser code.
- `signedImageUrl()` from `@axiolo/image/sign` builds signed transform URLs on your server.

The Astro integration ([`@axiolo/astro`](../astro)), the Next.js loader ([`@axiolo/next`](../next)) and the command line tool ([`@axiolo/optimize`](../optimize)) are built on this package.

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

## Transform URLs

The API can also optimize images on request. You give it the URL of your original image, and it returns a version sized for the page and encoded for the browser. Results are cached on the server.

```js
import { imageUrl } from '@axiolo/image/url';

imageUrl({
  key: 'img_0123456789abcdef0123',
  src: 'https://example.com/photos/hero.jpg',
  width: 1080,
  quality: 75,
});
// https://compressor.axiolo.com/api/img/img_0123456789abcdef0123?url=https%3A%2F%2Fexample.com%2Fphotos%2Fhero.jpg&w=1080&q=75
```

`@axiolo/image/url` has no Node.js imports, so you can use it in browser code. The image key is public.

Create an image key in [Settings](https://compressor.axiolo.com/settings) and list the hosts your images live on. The key only fetches images from those hosts.

How the server reads these URLs:

- Unsigned URLs may only set `url`, `w`, `q` and `f`. The server rounds `w` up to the next Next.js image size (3840 at most) and `q` to the nearest multiple of 5.
- `h`, `fit` and `pos` need a signed URL. You can also set a key to accept signed URLs only.
- `q` runs from 1 to 100 and defaults to 75. `w` and `h` go up to 8192.
- `f=auto`, the default, picks the format from the browser's `Accept` header: AVIF, WebP or the image's own format for browsers that take AVIF, WebP for browsers that only take WebP, and JPEG or PNG for the rest. Animated GIFs and SVGs keep their format.
- When the image can't be served (the monthly limit, no credits, an image that's already small, a first request that's still processing after about 25 seconds, a source that fails to download), the server redirects with a `302` to your original image, so the page still shows it. The `X-Error-Code` header says why.
- Mistakes in the URL itself answer with an error instead: `404` for an unknown key, `403` for a host the key doesn't list or a bad signature, and `400` for a bad parameter. Those images won't load, so check a page after you set things up.

`imageUrl` and `signedImageUrl` throw a `TypeError` for values the server would refuse, like a relative `src` or a quality of 0.

### Signed URLs

Sign URLs on your server with the key's signing secret. Never send the secret to a browser.

```js
import { signedImageUrl } from '@axiolo/image/sign';

signedImageUrl({
  key: 'img_0123456789abcdef0123',
  signingSecret: process.env.AXIOLO_IMAGE_SIGNING_SECRET,
  src: 'https://example.com/photos/hero.jpg',
  width: 640,
  height: 480,
  fit: 'cover',
  position: 'left top',
});
```

The signature is an HMAC-SHA256 over the key and the parameters that are set, one `name=value` line each, in the order `url`, `w`, `h`, `q`, `f`, `fit`, `pos`. The values aren't URL-encoded. The URL carries the first 16 bytes of the HMAC as unpadded base64url in `s`.

## Compressing build folders

The helpers that `@axiolo/astro` and `@axiolo/optimize` use are exported too:

- `findFiles(dirs, { pdf })` lists JPEG, PNG, GIF and SVG files (and PDFs), skipping `node_modules` and folders whose names start with a dot.
- `optimizeFiles(client, paths, options)` runs a lossless same-format pass on each file and replaces it only when the result is smaller. It stops sending files after an error that would repeat, like a monthly limit.
- `OutputManifest` remembers the hashes of files that were already handled, so the next run skips them.

## License

MIT
