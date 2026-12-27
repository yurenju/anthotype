import type { Page } from '@playwright/test';
import {
  choose,
  drag,
  expect,
  getState,
  middleOf,
  open,
  params,
  screenColor,
  slider,
  test,
  waitUntilIdle,
} from '../fixtures.ts';

const undo = (page: Page) => page.getByRole('button', { name: '復原', exact: true });
const redo = (page: Page) => page.getByRole('button', { name: '重做' });
const current = async (page: Page) => (await getState(page)).history.current;
const names = async (page: Page) => (await getState(page)).history.steps.map((step) => step.name);

/** Drags to any other exposure and returns it. */
async function changeExposure(page: Page, distance: number): Promise<number> {
  await drag(page, await middleOf(await slider(page, '曝光')), distance);
  return (await params(page)).exposure;
}

/** The list is always there on a wide screen, and behind a button on a phone. */
async function openSteps(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: '步驟' });
  if (await button.isVisible()) await button.click();
}

test('one drag is one step, and every step can be undone', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  await expect(undo(page)).toBeDisabled();

  const at = await middleOf(await slider(page, '曝光'));
  await drag(page, at, 40, 0, true);
  expect((await params(page)).exposure).not.toBe(0);
  expect(await names(page)).toEqual(['打開照片']);
  // Undoing in the middle of a drag would fight with the finger.
  await page.keyboard.press('Control+z');
  expect((await params(page)).exposure).not.toBe(0);
  await page.mouse.up();
  const first = await params(page);
  const signed = `${first.exposure > 0 ? '+' : ''}${first.exposure.toFixed(2)}`;
  expect(await names(page)).toEqual(['打開照片', `曝光 ${signed}`]);

  const second = await changeExposure(page, 40);
  expect(second).not.toBe(first.exposure);
  await undo(page).click();
  await expect(page.getByText('復原：曝光')).toBeVisible();
  expect(await params(page)).toEqual(first);
  await undo(page).click();
  expect((await params(page)).exposure).toBe(0);
  await expect(undo(page)).toBeDisabled();
  await redo(page).click();
  await redo(page).click();
  await expect(redo(page)).toBeDisabled();
  expect((await params(page)).exposure).toBe(second);
});

test('a touch without a change is no step', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const exposure = await slider(page, '曝光');
  await exposure.click();
  const at = await middleOf(exposure);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y, { steps: 5 });
  await page.mouse.move(at.x + 3, at.y, { steps: 5 });
  await page.mouse.up();
  expect(await names(page)).toEqual(['打開照片']);
});

test('clarity makes a step like the other sliders', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const clarity = await slider(page, '清晰度');
  await clarity.focus();
  await page.keyboard.down('ArrowRight');
  for (let i = 0; i < 7; i++) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  expect(await names(page)).toEqual(['打開照片', '清晰度 +8']);
  await undo(page).click();
  expect((await params(page)).clarity).toBe(0);
  await redo(page).click();
  expect((await params(page)).clarity).toBe(8);
  await page.getByRole('banner').getByRole('button', { name: '重設' }).click();
  expect((await params(page)).clarity).toBe(0);
});

test('a held key is one step', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  await (await slider(page, '曝光')).focus();
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  expect(await names(page)).toEqual(['打開照片', '曝光 +0.15']);
});

test(
  'the list goes to any step, and a new change drops the later ones',
  { tag: '@both' },
  async ({ page }) => {
    await open(page);
    await choose(page, 'white-xy.dng');
    const first = await changeExposure(page, 40);
    await changeExposure(page, 40);
    await changeExposure(page, 40);
    await openSteps(page);
    // The newest is on top.
    const steps = page.getByRole('listitem').getByRole('button');
    await expect(steps).toHaveCount(4);
    await expect(steps.nth(3)).toHaveText('打開照片');
    await expect(steps.nth(0)).toHaveAttribute('aria-current', 'step');
    await steps.nth(2).click();
    expect((await params(page)).exposure).toBe(first);
    await expect(steps.nth(2)).toHaveAttribute('aria-current', 'step');
    await expect(page.getByText('已復原')).toHaveCount(2);
    await page.keyboard.press('Escape');

    await (await slider(page, '色調')).focus();
    await page.keyboard.press('ArrowRight');
    const after = await names(page);
    expect(after).toHaveLength(3);
    expect(after[2]).toContain('色調');
    await expect(redo(page)).toBeDisabled();
  },
);

test('shortcuts undo and redo', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const exposure = await changeExposure(page, 40);
  for (const key of ['Control', 'Meta']) {
    await page.keyboard.press(`${key}+z`);
    expect((await params(page)).exposure).toBe(0);
    await page.keyboard.press(`${key}+Shift+z`);
    expect((await params(page)).exposure).toBe(exposure);
  }
});

test('reset is a step that can be undone', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const exposure = await changeExposure(page, 40);
  const reset = page.getByRole('banner').getByRole('button', { name: '重設' });
  await reset.click();
  expect((await params(page)).exposure).toBe(0);
  await expect(reset).toBeDisabled();
  expect((await names(page)).at(-1)).toBe('重設');
  await undo(page).click();
  expect((await params(page)).exposure).toBe(exposure);
});

test('holding compare shows the unedited photo', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  await page.evaluate(() => {
    const { getState, setParams } = window.__anthotype;
    setParams({ ...getState().params, exposure: 1 });
  });
  // Gray 160, which is 218 one stop brighter.
  const findPatch = async () => {
    const canvas = await page.locator('#view canvas').boundingBox();
    if (!canvas) throw new Error('no photo');
    return {
      x: canvas.x + (canvas.width * 40) / 96,
      y: canvas.y + (canvas.height * 54) / 64,
    };
  };
  const place = async () => (await page.locator('#view canvas').boundingBox())?.width;
  const fitted = await findPatch();
  await page.mouse.dblclick(fitted.x, fitted.y);
  const patch = await findPatch();
  const [zoomed, before] = [await place(), await getState(page)];

  const expectGray = (value: number) =>
    expect
      .poll(async () => Math.abs((await screenColor(page, patch)) - value))
      .toBeLessThanOrEqual(1);
  await expectGray(218);
  const compare = page.getByRole('button', { name: '比較' });
  const at = await middleOf(compare);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await expect(page.getByText('原圖', { exact: true })).toBeVisible();
  await expectGray(160);
  expect(await place()).toBe(zoomed);
  await page.mouse.up();
  await expect(page.getByText('原圖', { exact: true })).toBeHidden();
  await expectGray(218);
  const after = await getState(page);
  expect([after.params, after.history]).toEqual([before.params, before.history]);

  const isStopped = await compare.evaluate(
    (button) =>
      !button.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true })),
  );
  expect(isStopped).toBe(true);
});

test('a new photo starts without steps, a lost device keeps them', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const exposure = await changeExposure(page, 40);
  await page.evaluate(() => window.__anthotype.simulateDeviceLoss());
  await page.waitForFunction(() => window.__anthotype.getState().deviceLosses === 1);
  await waitUntilIdle(page);
  expect(await current(page)).toBe(1);
  await undo(page).click();
  expect((await params(page)).exposure).toBe(0);
  await redo(page).click();
  expect((await params(page)).exposure).toBe(exposure);

  await choose(page, 'neutral.dng');
  expect(await names(page)).toEqual(['打開照片']);
  await expect(undo(page)).toBeDisabled();
});
