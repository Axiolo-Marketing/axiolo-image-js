/** Output formats the API can produce. `auto` lets the server pick the smallest. */
export type OutputFormat =
  'auto' | 'webp' | 'avif' | 'jpeg' | 'png' | 'jxl' | 'gif' | 'svg';

/**
 * How a resize to both a width and a height treats a different aspect ratio.
 * The names follow Sharp.
 *
 * - `inside`: fit within the box and keep the aspect ratio (the server default).
 * - `contain`: same as `inside`.
 * - `cover`: crop to the box at `position`, then scale to it.
 * - `fill`: stretch to the box.
 * - `outside`: keep the aspect ratio and cover the box without cropping.
 */
export type Fit = 'inside' | 'cover' | 'contain' | 'fill' | 'outside';

/** PDF presets, from the least to the most aggressive after `default`. */
export type PdfPreset = 'default' | 'prepress' | 'printer' | 'ebook' | 'screen';

/**
 * Where a compressed image came from.
 *
 * `HIT`, `MISS`, `STALE` and `BYPASS` come from the server's X-Cache header. `STALE` is a
 * result from before an update to the API's compression, while the API compresses the image
 * again for free. The local cache doesn't keep it, so a later build gets the new result.
 * `LOCAL` means the client's own cache answered and no request was sent.
 */
export type CacheStatus = 'HIT' | 'MISS' | 'STALE' | 'BYPASS' | 'LOCAL';

/** Options for createClient. Every field is optional. */
export interface ClientOptions {
  /** API key from https://compressor.axiolo.com/settings. Defaults to AXIOLO_API_KEY. */
  apiKey?: string | undefined;
  /** API origin. Defaults to AXIOLO_BASE_URL, then https://compressor.axiolo.com. */
  baseUrl?: string | undefined;
  /** Most requests in flight at once, polling included. Defaults to 4. */
  concurrency?: number | undefined;
  /** Retries after a network error or a 5xx response. Defaults to 3. */
  retries?: number | undefined;
  /** Folder for a local result cache. A hit returns without any request. Off by default. */
  cacheDir?: string | undefined;
  /** fetch implementation to use. Defaults to the global fetch. */
  fetch?: typeof globalThis.fetch | undefined;
  /** Wait between status checks while the server is still working. Defaults to 2000. */
  pollIntervalMs?: number | undefined;
  /** Time limit for one HTTP request. Defaults to 120000. */
  requestTimeoutMs?: number | undefined;
  /** Time limit for waiting on one queued compression. Defaults to 600000. */
  maxWaitMs?: number | undefined;
}

/** Options for client.compress. */
export interface CompressOptions {
  /** Output format. Use the input's own format for a same-format pass. */
  format: OutputFormat;
  /** 0 to 100. Defaults to 80. Ignored by lossless passes. */
  quality?: number | undefined;
  /** Lossless JPEG, PNG and GIF output. Defaults to false. */
  lossless?: boolean | undefined;
  /** Remove EXIF and other metadata, color profiles included. Defaults to true. */
  stripMetadata?: boolean | undefined;
  /** Target width in pixels. */
  width?: number | undefined;
  /** Target height in pixels. */
  height?: number | undefined;
  /** How to fit a resize to both width and height. Server default is `inside`. */
  fit?: Fit | undefined;
  /** CSS object-position for `cover` crops, like "center", "left top" or "25% 75%". */
  position?: string | undefined;
  /** File name sent with the upload. Defaults to `image.<ext>`. */
  filename?: string | undefined;
}

/** What client.compress returns. */
export interface CompressResult {
  /** The compressed file. */
  data: Uint8Array;
  /** Format of `data`, like "webp" or "jpeg". */
  format: string;
  /** Where the result came from. */
  cache: CacheStatus;
  /** Size of the input in bytes. */
  originalSize: number;
  /** Size of `data` in bytes. */
  compressedSize: number;
  /** Output width in pixels, when the server reports it. */
  width?: number | undefined;
  /** Output height in pixels, when the server reports it. */
  height?: number | undefined;
  /** Why `auto` picked this format. */
  formatReason?: string | undefined;
}

/** Options for client.compressPdf. */
export interface CompressPdfOptions {
  /** Ghostscript preset. Defaults to `prepress`. */
  preset?: PdfPreset | undefined;
  /** File name sent with the upload. Defaults to `document.pdf`. */
  filename?: string | undefined;
}

/** What client.compressPdf returns. */
export interface CompressPdfResult {
  /** The compressed PDF. */
  data: Uint8Array;
  /** Size of the input in bytes. */
  originalSize: number;
  /** Size of `data` in bytes. */
  compressedSize: number;
  /** True when the PDF has form fields, so only the lossless pass ran. */
  formFieldsKept: boolean;
  /** Preset that produced the file. Can differ from the one asked for on scans. */
  presetUsed: PdfPreset;
  /** True when every image was downsampled to make a scan smaller. */
  imagesDownsampled: boolean;
}

/** Formats client.compressVariants can make. */
export type VariantOutputFormat = 'avif' | 'jxl' | 'webp' | 'jpeg' | 'png';

/** Copies of an image in one format at one quality, at several widths. */
export interface VariantSet {
  format: VariantOutputFormat;
  /** 0 to 100. */
  quality: number;
  /** Widths in pixels. `null` is the image's own size. Images are never enlarged. */
  widths: ReadonlyArray<number | null>;
}

/** Options for client.compressVariants. */
export interface CompressVariantsOptions {
  /** The copies to make. */
  sets: readonly VariantSet[];
  /** Lossless JPEG and PNG output. Defaults to false. */
  lossless?: boolean | undefined;
  /** Remove EXIF and other metadata, color profiles included. Defaults to true. */
  stripMetadata?: boolean | undefined;
  /** File name sent with the upload. Defaults to `image.<ext>`. */
  filename?: string | undefined;
}

/** How one copy came out. */
export interface VariantCopy {
  format: VariantOutputFormat;
  quality: number;
  /** The width asked for, or `null` for the image's own size. */
  width: number | null;
  /**
   * `ready`: download it with client.compress at the same format, quality and width,
   * which the API answers from its cache for free. `not_smaller`: the image is already as
   * small as this copy gets. `failed`: see `error`.
   */
  status: 'ready' | 'not_smaller' | 'failed';
  /** For ready copies: `MISS` when this call made it, `HIT` or `STALE` when it was made before. */
  cache?: CacheStatus | undefined;
  /** Size of a ready copy in bytes. */
  size?: number | undefined;
  /** Why a copy isn't ready. */
  error?: string | undefined;
}

/** What client.compressVariants returns. */
export interface CompressVariantsResult {
  sourceSha256: string;
  /** Compressions this call counted toward the monthly limit, after any it gave back. */
  compressions: number;
  /** Credits this call used, after any it gave back. */
  credits: number;
  /** Every copy asked for, in the order of the sets and their widths. */
  copies: VariantCopy[];
}

/** An API client made by createClient. */
export interface AxioloClient {
  /** The API origin this client talks to, without a trailing slash. */
  readonly baseUrl: string;
  /** Compress or convert one image. */
  compress(input: Uint8Array, options: CompressOptions): Promise<CompressResult>;
  /**
   * Make copies of one image at several widths and formats, with at most one upload.
   * Each set counts as COPY_SET_UNITS compressions for its format when any of its copies
   * needs making, and as nothing when the API made them all before. Download the ready
   * copies with `compress`, which the API answers from its cache for free.
   */
  compressVariants(
    input: Uint8Array,
    options: CompressVariantsOptions
  ): Promise<CompressVariantsResult>;
  /** Compress one PDF. */
  compressPdf(
    input: Uint8Array,
    options?: CompressPdfOptions
  ): Promise<CompressPdfResult>;
}
