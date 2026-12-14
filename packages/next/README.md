# @axiolo/next

`next/image` with images optimized by the [Axiolo API](https://compressor.axiolo.com) at request time. Each image URL points at the API's transform endpoint, which resizes the original for the requested width, picks AVIF, WebP or the original format for the browser, and caches the result.

- No image server of your own, so it works with `output: "export"` and on any host.
- Nothing extra runs during `next build`.
- If the API can't serve an image, it redirects to your original, so pages don't break.

## Set up

```sh
npm install @axiolo/next
```

1. Create an image key at [compressor.axiolo.com/settings](https://compressor.axiolo.com/settings) and add your site's host to it, plus the host of any remote images you use. The key only fetches images from the hosts it lists. Image keys are public, so they're safe in browser code.

2. Add the key and your site's public address to `.env`:

   ```sh
   NEXT_PUBLIC_AXIOLO_IMAGE_KEY=img_your_key
   NEXT_PUBLIC_SITE_URL=https://example.com
   ```

   The API fetches your originals from this address, so it has to be reachable from the internet.

3. Create a loader file in your project:

   ```ts
   // axiolo-loader.ts
   import { createLoader } from '@axiolo/next';

   export default createLoader({
     key: process.env.NEXT_PUBLIC_AXIOLO_IMAGE_KEY,
     siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
   });
   ```

   Next.js copies `NEXT_PUBLIC_` values into browser code only where they're written out in full like this, so keep this file in your project.

4. Point `next.config.ts` at it:

   ```ts
   import type { NextConfig } from 'next';

   const nextConfig: NextConfig = {
     images: {
       loader: 'custom',
       loaderFile: './axiolo-loader.ts',
     },
   };

   export default nextConfig;
   ```

That's it. Every `<Image>` now renders URLs like this:

```
https://compressor.axiolo.com/api/img/img_your_key?url=https%3A%2F%2Fexample.com%2Fphoto.jpg&w=828&q=75
```

### Static export

With `output: "export"`, Next.js has no image server, and a custom loader is how you optimize images. Keep `loader: 'custom'` and `loaderFile` next to `output`:

```ts
const nextConfig: NextConfig = {
  output: 'export',
  images: {
    loader: 'custom',
    loaderFile: './axiolo-loader.ts',
  },
};
```

### The default export

The package's default export is a ready-made loader that reads `NEXT_PUBLIC_AXIOLO_IMAGE_KEY`, `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_AXIOLO_BASE_URL`. You can pass it as the `loader` prop in a client component. Whether those values reach browser code depends on how your bundler handles packages, so the project loader file above is the safer choice.

## Options

`createLoader(options)` takes:

| Option    | Default                         | What it does                                                                          |
| --------- | ------------------------------- | ------------------------------------------------------------------------------------- |
| `key`     | none                            | Public image key. Without it, the loader returns `src` unchanged.                     |
| `siteUrl` | none                            | Your site's public origin. Relative `src` values are resolved against it.             |
| `baseUrl` | `https://compressor.axiolo.com` | API origin.                                                                           |
| `format`  | the server's `auto`             | Force one output format, like `'avif'`. `auto` follows the browser's `Accept` header. |

## When src comes back unchanged

The loader returns `src` as it is when:

- there's no key,
- `src` is a `data:` or `blob:` URL,
- `src` is relative and there's no `siteUrl`,
- `src` is relative and `NODE_ENV` is `development`, because the API can't fetch `localhost`.

In development, Next.js prints a "does not implement width" warning for those local images. It's expected: they're served as they are until you deploy.

## Good to know

- The loader builds unsigned URLs, so it can only set the width, quality and format. That's all `next/image` passes to a loader. It never needs a secret.
- The server rounds widths up to the next Next.js image size and quality to the nearest multiple of 5. The default `deviceSizes` and `imageSizes` already match those sizes.
- Next.js 16 passes a `quality` prop to the loader as it is. It warns in development when the value isn't in `images.qualities` (default `[75]`), so add the values you use there.
- Remote images work too. Pass their full URL as `src`, and add their host to the image key.
- A URL the API refuses (an unknown key, a host the key doesn't list) answers with an error, and that image won't load. Check a page after you deploy.
- The first request for each size is optimized on the fly. After that the API serves it from cache, and those requests cost no credits. An image the API can't make smaller redirects to the original without being tried again.
- After an update to the API's compression, visitors keep getting the current file while the API compresses each image again in the background, for free.

## Compress at build time instead

To compress files once during the build instead of on request, use [`@axiolo/optimize`](../optimize) on the export folder:

```sh
next build && npx @axiolo/optimize out/
```

It keeps every file's name and format, so you can use it with or without this loader.

## License

MIT
