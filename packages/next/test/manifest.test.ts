import { describe, expect, it } from 'vitest';

import {
  findImage,
  pickWidth,
  readManifest,
  staticImageKey,
  variantUrl,
} from '../src/manifest.js';
import type { ImageManifest, ManifestImage } from '../src/manifest.js';

const TEAM: ManifestImage = {
  path: '/_axiolo/team-111111111111',
  formats: { avif: [384, 900], webp: [384, 900] },
};
const HERO: ManifestImage = {
  path: '/_axiolo/hero-v2-222222222222',
  formats: { webp: [384, 640, 1080, 1200] },
  opaque: true,
};
const MANIFEST: ImageManifest = {
  version: 1,
  formats: ['avif', 'webp'],
  images: {
    '/images/team.jpg': TEAM,
    '/images/my photo.jpg': TEAM,
    'hero.v2.jpg@1200x800': HERO,
  },
};

describe('findImage', () => {
  it.each([
    ['a public path', '/images/team.jpg', TEAM],
    ['a path with a query and a hash', '/images/team.jpg?v=2#top', TEAM],
    ['a percent-encoded path', '/images/my%20photo.jpg', TEAM],
    ['a path nobody prepared', '/images/other.jpg', undefined],
    ['a remote URL', 'https://cdn.example.com/images/team.jpg', undefined],
    ['a protocol-relative URL', '//cdn.example.com/images/team.jpg', undefined],
    ['a relative path', 'images/team.jpg', undefined],
  ])('finds %s', (_name, src, expected) => {
    expect(findImage(MANIFEST, src)).toBe(expected);
  });

  it.each([
    ['Turbopack', '/_next/static/media/hero.v2.1jbihdx6q9xid.jpg'],
    ['webpack', '/_next/static/media/hero.v2.cbdc6baf.jpg'],
    [
      'a basePath and a deployment id',
      '/docs/_next/static/media/hero.v2.cbdc6baf.jpg?dpl=abc',
    ],
  ])('finds an imported image named by %s', (_name, src) => {
    expect(findImage(MANIFEST, { src, width: 1200, height: 800 })).toBe(HERO);
  });

  it('finds an image inside a module object', () => {
    const data = {
      src: '/_next/static/media/hero.v2.cbdc6baf.jpg',
      width: 1200,
      height: 800,
    };
    expect(findImage(MANIFEST, { default: data })).toBe(HERO);
  });

  it('tells imported images with the same name apart by size', () => {
    const src = '/_next/static/media/hero.v2.cbdc6baf.jpg';
    expect(findImage(MANIFEST, { src, width: 600, height: 400 })).toBeUndefined();
  });
});

describe('pickWidth', () => {
  it.each([
    [300, 384],
    [384, 384],
    [385, 640],
    [5000, 1200],
  ])('picks the copy for %i pixels', (wanted, expected) => {
    expect(pickWidth([384, 640, 1080, 1200], wanted)).toBe(expected);
  });
});

describe('manifest helpers', () => {
  it('builds keys and URLs', () => {
    expect(staticImageKey('hero.jpg', 1200, 800)).toBe('hero.jpg@1200x800');
    expect(variantUrl(HERO, 'jpeg', 640)).toBe('/_axiolo/hero-v2-222222222222-640.jpg');
  });

  it('drops formats it does not know', () => {
    const manifest = readManifest({
      version: 1,
      formats: ['heic', 'avif', 'webp'],
      images: {},
    });
    expect(manifest.formats).toEqual(['avif', 'webp']);
  });

  it('rejects a manifest from another version', () => {
    expect(() => readManifest({ version: 2, formats: ['webp'], images: {} })).toThrow(
      /version 2.*Run axiolo-next again/
    );
  });
});
