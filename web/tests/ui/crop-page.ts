import type { Page } from '@playwright/test';
import { choose, expect, getState, open, params } from '../fixtures.ts';

export const isPhone = (page: Page) => page.viewportSize()?.width === 390;

/** Goes to the page of the crop, or away from it. */
export async function setCropping(page: Page, on: boolean): Promise<void> {
  if (isPhone(page)) await page.getByRole('tab', { name: on ? '裁切' : '亮度' }).click();
  else await page.getByRole('button', { name: on ? '裁切' : '調整', exact: true }).click();
  await expect(page.locator('#crop-frame')).toBeVisible({ visible: on });
}

/** Opens a photo of 96 x 64 pixels and its crop. */
export async function openCrop(page: Page): Promise<void> {
  await open(page);
  await choose(page, 'white-xy.dng');
  await setCropping(page, true);
}

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const names = async (page: Page) =>
  (await getState(page)).history.steps.map((step) => step.name);
export const crop = async (page: Page) => (await params(page)).crop;

/** The frame on the screen. */
export async function frame(page: Page) {
  const box = await page.locator('#crop-frame rect').boundingBox();
  if (!box) throw new Error('no frame');
  // The line is half inside and half outside, and counts here.
  const [x, y, width, height] = [box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1];
  return { left: x, top: y, right: x + width, bottom: y + height, width, height };
}

/** Waits until it is back in the middle of the stage, after letting go. */
export async function settledFrame(page: Page) {
  const stage = await page.locator('#view').boundingBox();
  if (!stage) throw new Error('no stage');
  const padding = isPhone(page) ? 32 : 36;
  await expect
    .poll(async () => {
      const { left, top, width, height } = await frame(page);
      const isLargest = Math.min(stage.width - width, stage.height - height) - 2 * padding;
      const x = left + width / 2 - stage.x - stage.width / 2;
      const y = top + height / 2 - stage.y - stage.height / 2;
      return Math.max(Math.abs(isLargest), Math.abs(x), Math.abs(y));
    })
    .toBeLessThan(0.1);
  return frame(page);
}

export const canvasSize = async (page: Page) => {
  const box = await page.locator('#view canvas').boundingBox();
  if (!box) throw new Error('no photo');
  return box;
};
