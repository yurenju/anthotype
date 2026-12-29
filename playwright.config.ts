import { defineConfig, devices } from '@playwright/test';
import { type Backend, chromiumOptions } from './scripts/chromium.ts';

const port = 4817;
const cloudPort = 4818;
/** The Worker with a local D1 and R2. */
export const cloudUrl = `http://localhost:${cloudPort}/`;

export interface Options {
  backend: Backend;
}

export default defineConfig<Options>({
  testDir: 'web/tests',
  globalSetup: './web/tests/global-setup.ts',
  outputDir: 'test-results',
  // Software rendering uses every core, so parallel tests only slow each other.
  workers: 1,
  // Not tests, see playwright.measure.config.ts.
  testIgnore: '**/*.measure.ts',
  timeout: 60_000,
  // Only keeps a flaky test from blocking others, see docs/agents/flaky-tests.md.
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }], ['./scripts/flaky-reporter.ts']]
    : 'line',
  use: {
    baseURL: `http://localhost:${port}/`,
    screenshot: 'only-on-failure',
    // Loads every file in the background, and `page.route` does not see what goes
    // through it. The test that needs it allows it.
    serviceWorkers: 'block',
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
      grepInvert: /@phone/,
      use: { viewport: { width: 1366, height: 820 } },
    },
  ],
  webServer: [
    {
      // `pnpm verify` tests the build; `pnpm test:browser` tests the sources.
      // Without `--bypass-lock`, Vite may refuse to start right after an earlier
      // run, because it takes the server that has just been killed for a live one.
      command: process.env.ANTHOTYPE_TEST_BUILD
        ? `pnpm exec vite preview web --bypass-lock --strictPort --port ${port}`
        : `pnpm exec vite web --bypass-lock --strictPort --port ${port}`,
      url: `http://localhost:${port}/`,
    },
    {
      command: `node scripts/cloud.ts --test --port ${cloudPort}`,
      url: cloudUrl,
      timeout: 120_000,
    },
  ],
});
