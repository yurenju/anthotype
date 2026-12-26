import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';
import type { Options } from '../../playwright.config.ts';
import type { State } from '../src/editor.ts';

export const test = base.extend<Options>({ backend: ['webgpu', { option: true }] });
export { expect };

export const getState = (page: Page): Promise<State> =>
  page.evaluate(() => window.__anthotype.getState());

/** Opens the page on one backend and waits until it can be used. */
export async function open(page: Page, backend: string): Promise<void> {
  await page.goto(`./?backend=${backend}`);
  await waitUntilIdle(page);
  expect((await getState(page)).gpu?.backend).toBe(backend);
}

/** Waits for loading, switching or rebuilding to end, whatever the result. */
export async function waitUntilIdle(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__anthotype?.getState().busy === false);
}

export const samplePath = (name: string): string =>
  fileURLToPath(new URL(`../../samples/${name}`, import.meta.url));

/** Chooses a file the way a user does. */
export async function choose(page: Page, name: string): Promise<State> {
  const loaded = page.waitForEvent('worker');
  await page.locator('#file').setInputFiles(samplePath(name));
  await loaded;
  await waitUntilIdle(page);
  return getState(page);
}

/** Colors at these positions of the picture. */
export const readColors = (page: Page, positions: [number, number][]): Promise<number[][]> =>
  page.evaluate(async (positions) => {
    const { width, rgba8 } = await window.__anthotype.readPixels();
    return positions.map(([x, y]) => [
      ...rgba8.slice((y * width + x) * 4, (y * width + x) * 4 + 3),
    ]);
  }, positions);
