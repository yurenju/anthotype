import { defineConfig, devices } from '@playwright/test';
import { type Backend, chromiumOptions } from './scripts/chromium.ts';

const port = 4817;
const cloudPort = 4818;
/** The Worker with a local D1 and R2. */
export const cloudUrl = `http://localhost:${cloudPort}/`;

export interface Options {
  backend: Backend;
}

// Tests with `@parked` do not run for now, because all of them together took too
// long. Issue #49 decides what happens to them.
const parked = process.env.ANTHOTYPE_PARKED ? [] : [/@parked/];

export default defineConfig<Options>({
  testDir: 'web/tests',
  globalSetup: './web/tests/global-setup.ts',
  outputDir: 'test-results',
  // Software rendering uses every core, so parallel tests only slow each other.
  workers: 1,
  grepInvert: parked,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'line',
  use: {
    baseURL: `http://localhost:${port}/`,
    screenshot: 'only-on-failure',
    launchOptions: chromiumOptions(),
  },
  projects: [
    // What depends on drawing runs on both backends.
    ...(['webgpu', 'webgl2'] as const).map((backend) => ({
      name: backend,
      testIgnore: 'ui/**',
      use: { ...devices['Pixel 7'], backend },
    })),
    // The rest runs once, on one backend and as wide as a computer. `@phone` is
    // for tests that only make sense on a phone, and `@both` for those whose
    // screen or gestures really differ.
    {
      name: 'phone',
      testMatch: 'ui/**',
      grep: /@phone|@both/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } },
    },
    {
      name: 'desktop',
      testMatch: 'ui/**',
      grepInvert: [...parked, /@phone/],
      use: { viewport: { width: 1366, height: 820 } },
    },
  ],
  webServer: [
    {
      // `pnpm verify` tests the build; `pnpm test:browser` tests the sources.
      command: process.env.ANTHOTYPE_TEST_BUILD
        ? `pnpm exec vite preview web --strictPort --port ${port}`
        : `pnpm exec vite web --strictPort --port ${port}`,
      url: `http://localhost:${port}/`,
    },
    {
      command: `node scripts/cloud.ts --test --port ${cloudPort}`,
      url: cloudUrl,
      timeout: 120_000,
    },
  ],
});
