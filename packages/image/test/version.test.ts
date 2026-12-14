import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { USER_AGENT } from '../src/client.js';
import { VERSION } from '../src/version.js';

describe('VERSION', () => {
  it('matches every package.json', async () => {
    for (const name of ['image', 'astro', 'next', 'optimize']) {
      const manifest = JSON.parse(
        await readFile(new URL(`../../${name}/package.json`, import.meta.url), 'utf8')
      ) as { version: string };
      expect({ name, version: manifest.version }).toEqual({ name, version: VERSION });
    }
  });

  it('goes in the User-Agent', () => {
    expect(USER_AGENT).toBe(`axiolo-image-js/${VERSION}`);
  });
});
