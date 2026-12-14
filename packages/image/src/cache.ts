import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** One stored result: the output bytes plus a small JSON document about them. */
export interface CacheEntry<T> {
  data: Uint8Array;
  meta: T;
}

/**
 * Write a file in one step, so readers never see half of it.
 *
 * The data goes to a temporary file in the same folder, which then replaces the target.
 */
export async function writeFileAtomic(
  path: string,
  data: Uint8Array | string,
  mode?: number
): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data, mode === undefined ? undefined : { mode });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * A folder of compressed results, keyed by input hash plus options hash.
 *
 * Each entry is `<key>.bin` (the output) and `<key>.json` (its metadata). The JSON file
 * is written last, so an entry without it counts as missing.
 */
export class LocalCache<T> {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Return the entry for the key, or undefined when there is none or it can't be read. */
  async get(key: string): Promise<CacheEntry<T> | undefined> {
    try {
      const metaText = await readFile(join(this.dir, `${key}.json`), 'utf8');
      const data = await readFile(join(this.dir, `${key}.bin`));
      return {
        data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        meta: JSON.parse(metaText) as T,
      };
    } catch {
      return undefined;
    }
  }

  /** Store an entry. Failures are ignored: the cache only saves work. */
  async set(key: string, data: Uint8Array, meta: T): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFileAtomic(join(this.dir, `${key}.bin`), data);
      await writeFileAtomic(join(this.dir, `${key}.json`), JSON.stringify(meta));
    } catch {
      // A read-only or full disk shouldn't fail the compression that already succeeded
    }
  }
}
