import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here('.'),
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: here('wrangler.jsonc') },
      miniflare: {
        bindings: {
          MIGRATIONS: await readD1Migrations(here('migrations')),
          DEPLOY_GUIDE: readFileSync(here('../docs/deploy.md'), 'utf8'),
          SETUP_CODE: '4f0a9c3be17d5826a0b1c2d3e4f5a697',
        },
      },
    })),
  ],
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    // Only keeps a flaky test from blocking others, see docs/agents/flaky-tests.md.
    ...(process.env.CI && {
      retry: 1,
      reporters: ['default', 'github-actions', here('flaky-reporter.ts')],
    }),
  },
});
