import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const imageSource = fileURLToPath(new URL('./packages/image/src/', import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against the TypeScript sources, so no build is needed first
    alias: [
      { find: /^@axiolo\/image$/, replacement: `${imageSource}index.ts` },
      { find: /^@axiolo\/image\/(url|sign)$/, replacement: `${imageSource}$1.ts` },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    environment: 'node',
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
  },
});
