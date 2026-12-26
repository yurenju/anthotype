import { test as base, expect, type Page } from '@playwright/test';
import type { Options } from '../../playwright.config.ts';
import type { State } from '../src/main.ts';

export const test = base.extend<Options>({ backend: ['webgpu', { option: true }] });
export { expect };

export const getState = (page: Page): Promise<State> =>
  page.evaluate(() => window.__anthotype.getState());

/** Waits for the page to finish loading and fails with its error, if any. */
export async function waitUntilReady(page: Page): Promise<State> {
  await page.waitForFunction(() => window.__anthotype?.getState().status !== 'loading');
  const state = await getState(page);
  expect(state.error).toBeNull();
  return state;
}
