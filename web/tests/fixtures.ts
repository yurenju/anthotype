import { fileURLToPath } from 'node:url';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import type { Options } from '../../playwright.config.ts';
import type { State } from '../src/editor.ts';

export const test = base.extend<Options>({ backend: ['webgpu', { option: true }] });
export { expect };

export const getState = (page: Page): Promise<State> =>
  page.evaluate(() => window.__anthotype.getState());

/** Opens the page on one backend and waits until it can be used. */
export async function open(page: Page, backend = 'webgpu'): Promise<void> {
  await page.goto(`./edit-page?backend=${backend}`);
  await waitUntilIdle(page);
  expect((await getState(page)).gpu?.backend).toBe(backend);
}

/** Waits for loading, switching or rebuilding to end, whatever the result. */
export async function waitUntilIdle(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__anthotype?.isIdle() === true);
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

/** On a phone, only the albums page of the library has one, so this goes there. */
export async function openMenu(page: Page): Promise<void> {
  const menu = page.getByRole('button', { name: '選單' });
  const back = page.getByRole('button', { name: '所有相簿' });
  await expect(menu.or(back).first()).toBeVisible();
  if (!(await menu.isVisible())) await back.click();
  await menu.click();
}

const TABS: Record<string, string[]> = {
  亮度: ['曝光', '對比', '亮部', '陰影', '白色', '黑色'],
  效果: ['紋理', '清晰度', '去朦朧'],
  細節: ['銳利化', '降噪'],
  顏色: ['色溫', '色調', '鮮豔度', '飽和度'],
};

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

/** The control of an adjustment. A phone shows one at a time, so this goes there. */
export async function slider(page: Page, name: string): Promise<Locator> {
  if (isPhone(page)) {
    const [tab] = Object.entries(TABS).find(([, items]) => items.includes(name)) ?? [];
    if (!tab) throw new Error(`no tab has ${name}`);
    await page.getByRole('tab', { name: tab }).click();
    await page.getByRole('button', { name }).click();
  }
  return page.getByRole('slider', { name, exact: true });
}

/** Where on a slider a finger lands. Nothing may depend on it. */
export async function middleOf(target: Locator): Promise<{ x: number; y: number }> {
  const box = await target.boundingBox();
  if (!box) throw new Error('not on the screen');
  return { x: box.x + box.width * 0.6, y: box.y + box.height * 0.6 };
}

/** Presses, moves in small steps and lets go, unless `hold` is set. */
export async function drag(
  page: Page,
  from: { x: number; y: number },
  dx: number,
  dy = 0,
  hold = false,
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  if (!hold) await page.mouse.up();
}

export const params = async (page: Page) => (await getState(page)).params;

/** Red channel of what is really on the screen at this place. */
export async function screenColor(page: Page, at: { x: number; y: number }): Promise<number> {
  const clip = { x: Math.round(at.x), y: Math.round(at.y), width: 1, height: 1 };
  const png = (await page.screenshot({ clip, scale: 'css' })).toString('base64');
  return page.evaluate(async (png) => {
    const blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
    const context = new OffscreenCanvas(1, 1).getContext('2d');
    context?.drawImage(await createImageBitmap(blob), 0, 0);
    return context?.getImageData(0, 0, 1, 1).data[0] ?? -1;
  }, png);
}
