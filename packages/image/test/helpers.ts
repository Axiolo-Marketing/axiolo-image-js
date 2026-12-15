import { createHash } from 'node:crypto';

import { vi } from 'vitest';

import { COPY_SET_UNITS } from '../src/constants.js';
import type { VariantOutputFormat } from '../src/types.js';

export const BASE_URL = 'https://api.test';

/** A request the stubbed fetch received. */
export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  fields: Record<string, string>;
  file: Uint8Array | undefined;
  filename: string | undefined;
}

export type Handler = (request: RecordedRequest) => Response | Promise<Response>;

/** A fetch stub that records requests and answers with the handler. */
export function stubFetch(handler: Handler) {
  const requests: RecordedRequest[] = [];
  const fetch = vi.fn<
    (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  >(async (input, init = {}) => {
    const fields: Record<string, string> = {};
    let file: Uint8Array | undefined;
    let filename: string | undefined;
    if (init.body instanceof FormData) {
      for (const [name, value] of init.body.entries()) {
        if (typeof value === 'string') fields[name] = value;
        else {
          file = new Uint8Array(await value.arrayBuffer());
          filename = value.name;
        }
      }
    }
    const request: RecordedRequest = {
      method: init.method ?? 'GET',
      url: new URL(String(input instanceof Request ? input.url : input)),
      headers: new Headers(init.headers),
      fields,
      file,
      filename,
    };
    requests.push(request);
    return handler(request);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, mock: fetch, requests };
}

export function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** A JPEG-looking buffer of the given size. */
export function fakeJpeg(size = 64, seed = 1): Uint8Array {
  const data = new Uint8Array(size);
  data.set([0xff, 0xd8, 0xff, 0xe0]);
  for (let index = 4; index < size; index += 1) data[index] = (index * 31 + seed) % 256;
  return data;
}

/** A PNG-looking buffer of the given size. */
export function fakePng(size = 64, seed = 1): Uint8Array {
  const data = new Uint8Array(size);
  data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let index = 8; index < size; index += 1) data[index] = (index * 17 + seed) % 256;
  return data;
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function imageResponse(
  data: Uint8Array,
  headers: Record<string, string> = {}
): Response {
  return new Response(data as Uint8Array<ArrayBuffer>, {
    status: 200,
    headers: { 'Content-Type': 'image/webp', 'X-Cache': 'MISS', ...headers },
  });
}

export interface FakeApiOptions {
  /** Output for an upload. Return a Response to answer with it instead. */
  compress?: (
    input: Uint8Array,
    fields: Record<string, string>
  ) => Uint8Array | Response;
  /** Answer the first upload with 202 and a task to poll. */
  pendingOnce?: boolean;
}

interface FakeSet {
  format: VariantOutputFormat;
  quality: number;
  widths: Array<number | null>;
}

/** The fields client.compress sends for a copy, without source_sha256, in its order. */
function copyFields(
  set: FakeSet,
  width: number | null,
  request: RecordedRequest
): Record<string, string> {
  const fields: Record<string, string> = {
    output_format: set.format,
    quality: String(set.quality),
    lossless: request.fields.lossless ?? 'false',
    strip_metadata: request.fields.strip_metadata ?? 'true',
  };
  if (width !== null) {
    fields.resize_mode = 'pixels';
    fields.resize_width = String(width);
  }
  return fields;
}

/**
 * A stand-in for the compressor API: the sync endpoint (with its hash cache and 202), the
 * variants endpoint (filling the same cache), the status endpoint, and the PDF endpoint
 * with its download.
 */
export function fakeApi(options: FakeApiOptions = {}) {
  const cache = new Map<
    string,
    { data: Uint8Array; format: string; originalSize: number }
  >();
  const downloads = new Map<string, Uint8Array>();
  const notSmaller = new Map<string, string>();
  let pendingSent = false;
  const compress =
    options.compress ??
    ((input: Uint8Array) => input.slice(0, Math.ceil(input.length / 2)));

  const handler: Handler = (request) => {
    const path = request.url.pathname;
    if (request.method === 'POST' && path === '/api/imagecompress/sync') {
      const { source_sha256: hash, ...optionFields } = request.fields;
      const key = `${hash}:${JSON.stringify(optionFields)}`;
      const hit = cache.get(key);
      const format =
        request.fields.output_format === 'auto'
          ? 'webp'
          : (request.fields.output_format ?? 'webp');
      if (hit) {
        return imageResponse(hit.data, {
          'Content-Type': `image/${hit.format}`,
          'X-Cache': 'HIT',
          'X-Output-Format': hit.format,
          'X-Original-Size': String(hit.originalSize),
          'X-Compressed-Size': String(hit.data.length),
          'X-Source-SHA256': hash ?? '',
        });
      }
      if (!request.file) return jsonResponse(404, { detail: 'No cached result.' });
      if (options.pendingOnce && !pendingSent) {
        pendingSent = true;
        return jsonResponse(
          202,
          { task_id: 'task-1', status: 'processing' },
          { Location: '/api/imagecompress/status/task-1' }
        );
      }
      const output = compress(request.file, request.fields);
      if (output instanceof Response) return output;
      cache.set(key, { data: output, format, originalSize: request.file.length });
      return imageResponse(output, {
        'Content-Type': `image/${format}`,
        'X-Cache': 'MISS',
        'X-Output-Format': format,
        'X-Original-Size': String(request.file.length),
        'X-Compressed-Size': String(output.length),
        'X-Width': request.fields.resize_width ?? '800',
        'X-Height': request.fields.resize_height ?? '600',
        'X-Source-SHA256': hash ?? '',
      });
    }
    if (request.method === 'POST' && path === '/api/imagecompress/variants') {
      return variants(request);
    }
    if (request.method === 'GET' && path.startsWith('/api/imagecompress/status/')) {
      return jsonResponse(200, { status: 'success', progress: 100 });
    }
    if (request.method === 'POST' && path === '/api/pdfcompress' && request.file) {
      const output = compress(request.file, request.fields);
      if (output instanceof Response) return output;
      const name = `/static/compressed/${sha256(request.file).slice(0, 8)}/document_opt.pdf`;
      downloads.set(name, output);
      return jsonResponse(200, {
        file_url: `${request.url.origin}${name}`,
        ratio: 1 - output.length / request.file.length,
        saved_bytes: request.file.length - output.length,
        original_size: request.file.length,
        compressed_size: output.length,
        form_fields_kept: false,
        quality_level: Number(request.url.searchParams.get('quality_level')),
        images_downsampled: false,
      });
    }
    const download = downloads.get(path);
    if (request.method === 'GET' && download) {
      return new Response(download as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    }
    return jsonResponse(404, { detail: 'Not Found' });
  };

  /**
   * Like the API: copies go into the same cache the sync endpoint reads, each set counts
   * COPY_SET_UNITS when it makes a copy, and a set with no ready copy is given back.
   */
  async function variants(request: RecordedRequest): Promise<Response> {
    const hash = request.fields.source_sha256 ?? '';
    const sets = JSON.parse(request.fields.sets ?? '[]') as FakeSet[];
    const keyOf = (set: FakeSet, width: number | null) =>
      `${hash}:${JSON.stringify(copyFields(set, width, request))}`;
    const missing = sets.some((set) =>
      set.widths.some((width) => {
        const key = keyOf(set, width);
        return !cache.has(key) && !notSmaller.has(key);
      })
    );
    if (missing && !request.file) {
      return jsonResponse(404, {
        detail: "Some copies aren't made yet. Upload the file.",
      });
    }
    let compressions = 0;
    let returned = 0;
    const answer = [];
    for (const set of sets) {
      let made = false;
      let ready = false;
      const copies = [];
      for (const width of set.widths) {
        const key = keyOf(set, width);
        const hit = cache.get(key);
        if (hit) {
          ready = true;
          copies.push({ width, status: 'ready', cache: 'HIT', size: hit.data.length });
          continue;
        }
        const remembered = notSmaller.get(key);
        if (remembered !== undefined || !request.file) {
          copies.push({ width, status: 'not_smaller', error: remembered });
          continue;
        }
        made = true;
        const output = compress(request.file, copyFields(set, width, request));
        if (output instanceof Response) {
          const code = output.headers.get('x-error-code');
          if (output.status !== 422) return output;
          const detail = ((await output.json()) as { detail?: string }).detail;
          if (code === 'not_smaller') {
            notSmaller.set(key, detail ?? 'Already as small as it gets.');
            copies.push({ width, status: 'not_smaller', error: detail });
          } else {
            copies.push({ width, status: 'failed', error: detail });
          }
          continue;
        }
        cache.set(key, {
          data: output,
          format: set.format,
          originalSize: request.file.length,
        });
        ready = true;
        copies.push({ width, status: 'ready', cache: 'MISS', size: output.length });
      }
      if (made) compressions += COPY_SET_UNITS[set.format];
      if (made && !ready) returned += COPY_SET_UNITS[set.format];
      answer.push({ format: set.format, quality: set.quality, copies });
    }
    const body = {
      source_sha256: hash,
      status: 'done',
      compressions,
      credits: 0,
      sets: answer,
      ...(returned > 0 ? { returned: { compressions: returned, credits: 0 } } : {}),
    };
    if (options.pendingOnce && !pendingSent && compressions > 0) {
      // The copies are made, but this answer says they're still processing
      pendingSent = true;
      return jsonResponse(202, { ...body, status: 'processing' });
    }
    return jsonResponse(200, body);
  }

  return { ...stubFetch(handler), cache };
}
