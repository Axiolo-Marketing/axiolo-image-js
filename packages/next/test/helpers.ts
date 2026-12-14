import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A PNG header for the given size, followed by made-up bytes. */
export function sizedPng(
  width: number,
  height: number,
  seed = 1,
  length = 256
): Uint8Array {
  const data = new Uint8Array(length);
  data.set([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
  ]);
  const view = new DataView(data.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  for (let index = 24; index < length; index += 1)
    data[index] = (index * 13 + seed) % 256;
  return data;
}

/** A JPEG with a frame header for the given size, followed by made-up bytes. */
export function sizedJpeg(
  width: number,
  height: number,
  seed = 1,
  length = 256
): Uint8Array {
  const data = new Uint8Array(length);
  // SOI, then SOF0: length 17, 8-bit precision, height, width, 3 components
  data.set([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    3,
  ]);
  for (let index = 21; index < length; index += 1)
    data[index] = (index * 7 + seed) % 256;
  return data;
}

/** A temporary Next.js-like project folder. */
export async function makeProject() {
  const root = await mkdtemp(join(tmpdir(), 'axiolo-next-'));
  const put = async (path: string, data: Uint8Array | string) => {
    const full = join(root, path);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, data);
  };
  await put('package.json', '{"name":"site","private":true}');
  return {
    root,
    put,
    read: (path: string) => readFile(join(root, path)),
    readJson: async (path: string) =>
      JSON.parse(await readFile(join(root, path), 'utf8')) as unknown,
    list: async (path: string) =>
      (await readdir(join(root, path)).catch(() => [] as string[])).toSorted(),
    remove: (path: string) => rm(join(root, path), { force: true }),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
