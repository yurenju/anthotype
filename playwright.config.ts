import { defineConfig, devices } from '@playwright/test';
import { type Backend, chromiumOptions } from './scripts/chromium.ts';

const port = 4817;

export interface Options {
  backend: Backend;
}

export default defineConfig<Options>({
  testDir: 'web/tests',
  outputDir: 'test-results',
  // Software rendering uses every core, so parallel tests only slow each other.
  workers: 1,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'line',
  use: {
    baseURL: `http://localhost:${port}/`,
    screenshot: 'only-on-failure',
    launchOptions: chromiumOptions(),
  },
  projects: (['webgpu', 'webgl2'] as const).map((backend) => ({
    name: backend,
    use: { ...devices['Pixel 7'], backend },
  })),
  webServer: {
    // `pnpm verify` tests the build; `pnpm test:browser` tests the sources.
    command: process.env.ANTHOTYPE_TEST_BUILD
      ? `pnpm exec vite preview web --strictPort --port ${port}`
      : `pnpm exec vite web --strictPort --port ${port}`,
    url: `http://localhost:${port}/`,
  },
});
