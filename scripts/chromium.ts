import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { LaunchOptions } from '@playwright/test';
import { findChromium, run } from './tools.ts';

export type Backend = 'webgpu' | 'webgl2';

/** Chromium that can run both backends on a machine without a GPU. */
export function chromiumOptions(): LaunchOptions {
  const executablePath = findChromium();
  return {
    // Without one, tests can still be listed, see `requireChromium`.
    ...(executablePath && { executablePath }),
    args: [
      '--enable-unsafe-webgpu',
      '--use-webgpu-adapter=swiftshader',
      // Without Vulkan compositing the browser destroys the WebGPU device as
      // soon as it presents to a canvas.
      '--enable-features=Vulkan',
      '--use-vulkan=swiftshader',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
    ],
  };
}

export function requireChromium(): void {
  if (!findChromium()) throw new Error('Chromium is missing. Run `pnpm setup:dev` first.');
}

const majorOf = (version: string): string | undefined => /(\d+)\.\d+\.\d+\.\d+/.exec(version)?.[1];

/** What is wrong when these are different major versions of Chromium. */
export function describeMismatch(installed: string, expected: string): string | undefined {
  if (majorOf(installed) === majorOf(expected)) return undefined;
  return (
    `WARNING: the tests run in Chromium ${majorOf(installed)}, and in CI in ` +
    `${majorOf(expected)}. Choose the version of @playwright/test that comes with the same one.`
  );
}

/** A warning when this machine has another Chromium than CI, which installs the one of Playwright. */
export async function findMismatch(): Promise<string | undefined> {
  const file = findChromium();
  if (!file) return undefined;
  // Playwright does not export the list, so this looks for it next to the package.
  const { resolve } = createRequire(import.meta.url);
  const playwright = createRequire(resolve('@playwright/test')).resolve('playwright/package.json');
  const core = createRequire(playwright).resolve('playwright-core/package.json');
  const list: { browsers: { name: string; browserVersion?: string }[] } = JSON.parse(
    readFileSync(path.join(path.dirname(core), 'browsers.json'), 'utf8'),
  );
  const expected = list.browsers.find(({ name }) => name === 'chromium')?.browserVersion ?? '';
  return describeMismatch((await run(file, ['--version'])).output, expected);
}
