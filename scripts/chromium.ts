import type { LaunchOptions } from '@playwright/test';
import { findChromium } from './tools.ts';

export type Backend = 'webgpu' | 'webgl2';

/** Chromium that can run both backends on a machine without a GPU. */
export function chromiumOptions(): LaunchOptions {
  const executablePath = findChromium();
  if (!executablePath) throw new Error('Chromium is missing. Run `pnpm setup:dev` first.');
  return {
    executablePath,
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
