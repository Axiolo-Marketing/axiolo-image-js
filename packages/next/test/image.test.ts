import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { createImage } from '../src/image.js';
import type { ManifestInput } from '../src/manifest.js';

const MANIFEST: ManifestInput = {
  version: 1,
  formats: ['avif', 'webp'],
  images: {
    '/images/team.png': {
      path: '/_axiolo/team-111111111111',
      formats: { avif: [384, 640, 900], webp: [384, 640, 900] },
    },
    '/images/partial.jpg': {
      path: '/_axiolo/partial-333333333333',
      formats: { webp: [384, 800] },
      opaque: true,
    },
    'hero.jpg@1200x800': {
      path: '/_axiolo/hero-222222222222',
      formats: { avif: [384, 640, 1080, 1200], webp: [384, 640, 1080, 1200] },
      opaque: true,
    },
  },
};

const Image = createImage(MANIFEST);
const HERO = {
  src: '/_next/static/media/hero.cbdc6baf.jpg',
  width: 1200,
  height: 800,
  blurDataURL: 'data:image/jpeg;base64,AAAA',
};

function render(props: Parameters<typeof Image>[0]): string {
  return renderToStaticMarkup(createElement(Image, props));
}

function attribute(html: string, tag: string, name: string): string | undefined {
  const element = new RegExp(`<${tag}\\b[^>]*>`).exec(html)?.[0] ?? '';
  return new RegExp(`\\s${name}="([^"]*)"`)
    .exec(element)?.[1]
    ?.replaceAll('&amp;', '&');
}

describe('Image for a prepared image', () => {
  it('renders a picture with every width when sizes is set', () => {
    const html = render({
      src: '/images/team.png',
      alt: 'Team',
      width: 900,
      height: 600,
      sizes: '50vw',
    });

    expect(html).toMatch(
      /^<picture style="display:contents"><source type="image\/avif"/
    );
    expect(attribute(html, 'source', 'srcSet')).toBe(
      '/_axiolo/team-111111111111-384.avif 384w, /_axiolo/team-111111111111-640.avif 640w, /_axiolo/team-111111111111-900.avif 900w'
    );
    expect(attribute(html, 'source', 'sizes')).toBe('50vw');
    expect(attribute(html, 'img', 'srcSet')).toBe(
      '/_axiolo/team-111111111111-384.webp 384w, /_axiolo/team-111111111111-640.webp 640w, /_axiolo/team-111111111111-900.webp 900w'
    );
    expect(attribute(html, 'img', 'src')).toBe('/_axiolo/team-111111111111-900.webp');
    expect(attribute(html, 'img', 'alt')).toBe('Team');
    expect(attribute(html, 'img', 'width')).toBe('900');
    expect(attribute(html, 'img', 'loading')).toBe('lazy');
  });

  it('picks the copies nearest 1x and 2x for a fixed width', () => {
    const html = render({ src: '/images/team.png', alt: '', width: 300, height: 200 });

    expect(attribute(html, 'img', 'srcSet')).toBe(
      '/_axiolo/team-111111111111-384.webp 1x, /_axiolo/team-111111111111-640.webp 2x'
    );
    expect(attribute(html, 'img', 'src')).toBe('/_axiolo/team-111111111111-640.webp');
    expect(attribute(html, 'img', 'sizes')).toBeUndefined();
  });

  it('lists a copy once when 1x and 2x land on the same one', () => {
    const html = render({ src: '/images/team.png', alt: '', width: 100, height: 67 });
    expect(attribute(html, 'img', 'srcSet')).toBe(
      '/_axiolo/team-111111111111-384.webp 1x'
    );
  });

  it('fills its parent at 100vw like next/image', () => {
    const html = render({ src: '/images/team.png', alt: '', fill: true });

    expect(attribute(html, 'img', 'sizes')).toBe('100vw');
    expect(attribute(html, 'img', 'style')).toContain('position:absolute');
  });

  it('renders an imported image and keeps the blur placeholder on a JPEG', () => {
    const html = render({ src: HERO, alt: '', placeholder: 'blur' });

    expect(attribute(html, 'img', 'width')).toBe('1200');
    expect(attribute(html, 'img', 'src')).toBe('/_axiolo/hero-222222222222-1200.webp');
    expect(attribute(html, 'img', 'style')).toContain('background-image');
  });

  it('drops the blur placeholder on an image that can be transparent', () => {
    const html = render({
      src: '/images/team.png',
      alt: '',
      width: 900,
      height: 600,
      placeholder: 'blur',
      blurDataURL: 'data:image/png;base64,AAAA',
    });
    expect(attribute(html, 'img', 'style')).not.toContain('background-image');
  });

  it('renders a plain img when only the fallback format was made', () => {
    const html = render({
      src: '/images/partial.jpg',
      alt: '',
      width: 800,
      height: 600,
    });

    expect(html).toMatch(/^<img /);
    expect(attribute(html, 'img', 'src')).toBe(
      '/_axiolo/partial-333333333333-800.webp'
    );
  });

  it('loads a preloaded image eagerly with high priority', () => {
    const html = render({
      src: '/images/team.png',
      alt: '',
      width: 900,
      height: 600,
      preload: true,
    });

    expect(attribute(html, 'img', 'loading')).toBeUndefined();
    expect(attribute(html, 'img', 'fetchPriority')).toBe('high');
  });

  it('keeps overrideSrc for the img src', () => {
    const html = render({
      src: '/images/team.png',
      alt: '',
      width: 900,
      height: 600,
      overrideSrc: '/images/team.png',
    });
    expect(attribute(html, 'img', 'src')).toBe('/images/team.png');
  });
});

describe('Image for anything else', () => {
  it.each([
    ['an image nobody prepared', { src: '/images/other.jpg' }],
    ['an unoptimized image', { src: '/images/team.png', unoptimized: true }],
    [
      'an image with its own loader',
      { src: '/images/team.png', loader: () => '/custom.webp' },
    ],
  ])('hands %s to next/image', (_name, extra) => {
    const html = render({ alt: '', width: 900, height: 600, ...extra });

    expect(html).not.toContain('<picture');
    expect(html).not.toContain('/_axiolo/');
  });

  it('serves an unprepared image through the Next.js optimizer', () => {
    const html = render({ src: '/images/other.jpg', alt: '', width: 900, height: 600 });
    expect(attribute(html, 'img', 'src')).toMatch(
      /^\/_next\/image\?url=%2Fimages%2Fother\.jpg&w=1920&q=75/
    );
  });
});
