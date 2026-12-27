import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here('.'),
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: here('wrangler.jsonc') },
      miniflare: { bindings: { MIGRATIONS: await readD1Migrations(here('migrations')) } },
    })),
  ],
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/setup.ts'] },
});
