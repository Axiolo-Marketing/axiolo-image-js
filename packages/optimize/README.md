# @axiolo/optimize

Compress every JPEG, PNG, GIF and SVG in a build folder with the [Axiolo API](https://compressor.axiolo.com), in place. Files keep their names and formats, so links don't break, and a file changes only when the result is smaller. PDFs are optional.

- Works after any static build: Next.js `out/`, Astro `dist/`, Hugo `public/`, Eleventy `_site/` and so on.
- Reruns skip files it already handled, and a local cache answers repeat files without calling the API.
- `--json` prints one report for CI jobs and AI agents.

## Set up

Create an API key at [compressor.axiolo.com/settings](https://compressor.axiolo.com/settings) and set it in your environment:

```sh
export AXIOLO_API_KEY=your_key
```

Run it on your build folder:

```sh
npx @axiolo/optimize out/
```

Or add it to your build script:

```json
{
  "scripts": {
    "build": "next build && axiolo-optimize out/"
  },
  "devDependencies": {
    "@axiolo/optimize": "^0.1.0"
  }
}
```

Node.js 20 or later is required.

## Options

```
axiolo-optimize [options] [dirs...]
```

With no folders, it uses the current folder. It skips `node_modules` and folders whose names start with a dot.

| Option                | Default                                                 | What it does                                                                |
| --------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `--api-key <key>`     | `AXIOLO_API_KEY`                                        | API key.                                                                    |
| `--base-url <url>`    | `AXIOLO_BASE_URL`, then `https://compressor.axiolo.com` | API origin.                                                                 |
| `--concurrency <n>`   | `4`                                                     | Files in flight at once.                                                    |
| `--pdf`               | off                                                     | Include PDF files.                                                          |
| `--pdf-preset <name>` | `prepress`                                              | `default`, `prepress`, `printer`, `ebook` or `screen`. Turns on `--pdf`.    |
| `--dry-run`           | off                                                     | List the files that would be sent. No API calls, no changes, no key needed. |
| `--json`              | off                                                     | Print one JSON report on stdout.                                            |
| `--cache-dir <dir>`   | `node_modules/.cache/axiolo-optimize`                   | Where the local cache and the manifest live.                                |
| `-h`, `--help`        |                                                         | Show help.                                                                  |
| `-v`, `--version`     |                                                         | Show the version.                                                           |

## Output

One line per file that changed, then a total:

```
out/images/hero.jpg  333.5 kB -> 47.7 kB  -85.7%
out/icons/arrow.svg  287 B -> 199 B  -30.7%
Saved 333.7 kB (85.6%) across 2 of 5 files. 3 already as small as they get.
```

Errors go to stderr, one line per file.

With `--json`, you get one document on stdout:

```json
{
  "version": "0.1.0",
  "dryRun": false,
  "directories": ["out"],
  "files": [
    {
      "path": "out/images/hero.jpg",
      "format": "jpeg",
      "status": "optimized",
      "originalSize": 333465,
      "size": 47749,
      "savedBytes": 285716,
      "savedPercent": 85.7
    }
  ],
  "totals": {
    "files": 1,
    "optimized": 1,
    "notSmaller": 0,
    "skipped": 0,
    "dryRun": 0,
    "errors": 0,
    "originalBytes": 333465,
    "finalBytes": 47749,
    "savedBytes": 285716,
    "savedPercent": 85.7
  }
}
```

Each file's `status` is one of:

| Status        | Meaning                                                            |
| ------------- | ------------------------------------------------------------------ |
| `optimized`   | Replaced with a smaller file.                                      |
| `not_smaller` | Already as small as it gets. Left alone, and no credits were used. |
| `skipped`     | An earlier run already handled this exact file.                    |
| `dry_run`     | Would be sent (`--dry-run` only).                                  |
| `error`       | Something went wrong. `error.code` and `error.message` say what.   |

After an error that would repeat for every file (a bad key, no credits, the monthly limit, no network), the rest of the files aren't sent. They're reported as errors with the code `not_sent`.

## Exit codes

| Code | Meaning                                                |
| ---- | ------------------------------------------------------ |
| `0`  | Done. Files that were already small count as done.     |
| `1`  | At least one file failed.                              |
| `2`  | Bad usage, a folder that doesn't exist, or no API key. |

## In CI

```yaml
# .github/workflows/deploy.yml
- run: npm run build
- run: npx @axiolo/optimize out/ --json > optimize-report.json
  env:
    AXIOLO_API_KEY: ${{ secrets.AXIOLO_API_KEY }}
```

Cache `node_modules/.cache/axiolo-optimize` between runs to skip files that haven't changed.

## How it works

Each file gets a lossless pass in its own format: `jpegtran` for JPEG, `oxipng` for PNG, `gifsicle` for GIF and `svgo` for SVG, run by the API. Animated GIFs keep every frame. PDFs use the preset you pick. Metadata is removed, including color profiles, so wide-gamut photos can look slightly less saturated.

The client sends each file's SHA-256 before uploading it. Files the API has already seen come back without an upload, and those cache hits cost no credits. The manifest in the cache folder records every file it wrote or found already small, so the next run skips them.

## License

MIT
