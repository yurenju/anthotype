import type { Page } from '@playwright/test';
import {
  choose,
  expect,
  getState,
  open,
  params,
  samplePath,
  slider,
  test,
  waitUntilIdle,
} from '../fixtures.ts';

const historyOf = async (page: Page) => (await getState(page)).history;
/** The original and every step are written a moment after they are shown. */
const waitUntilStored = (page: Page) => page.waitForFunction(() => window.__anthotype.isStored());

/** How many files are in the folder of the originals. */
const originalsOf = (page: Page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    for await (const name of (await root.getDirectoryHandle('edited-originals')).keys()) {
      names.push(name);
    }
    return names.length;
  });

test.use({ serviceWorkers: 'allow' });

// What happens when something goes wrong is in the unit tests. This is about
// the storage, the locks, the history and the service worker of a real browser.
test('a photo and its steps are still there after a reload, in one tab at a time', async ({
  page,
  context,
}) => {
  await open(page);
  await expect(page.getByText('選一張照片開始')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '選擇照片' }).click();
  await (await chooser).setFiles(samplePath('white-xy.dng'));
  await waitUntilStored(page);
  await (await slider(page, '曝光')).focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Control+z');
  const before = await historyOf(page);
  expect([before.steps.length, before.current]).toEqual([3, 1]);

  await waitUntilStored(page);
  await page.reload();
  await waitUntilIdle(page);
  expect(await historyOf(page)).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  expect((await params(page)).exposure).toBe(before.steps[2]?.params.exposure);

  await waitUntilStored(page);

  // Another tab says why it cannot be edited there, and takes it over.
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.getByRole('alert')).toContainText('正在另一個分頁修');
  await expect(other.getByRole('slider').first()).toHaveAttribute('aria-disabled', 'true');
  await other.getByRole('button', { name: '裁切', exact: true }).click();
  await expect(other.getByRole('button', { name: '1:1', exact: true })).toBeDisabled();
  await expect(other.locator('#crop-frame')).toBeHidden();
  await other.getByRole('button', { name: '調整', exact: true }).click();
  await other.getByRole('button', { name: '在這裡修' }).click();
  await expect(other.locator('#view canvas')).toBeVisible();
  await waitUntilIdle(other);
  expect(await historyOf(other)).toEqual({ ...before, current: 2 });
  await expect(page.getByRole('alert')).toContainText('正在另一個分頁修');
  await other.close();

  // Going back closes the photo, and not the page.
  await page.goBack();
  await expect(page.getByRole('heading', { name: '裝置上的照片' })).toContainText('1 張');
  const photo = page.getByRole('button', { name: 'white-xy.dng' });
  const widthOfThumbnail = () =>
    photo.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth);
  await expect.poll(widthOfThumbnail).toBe(96);
  await photo.click();
  await waitUntilIdle(page);
  expect((await historyOf(page)).current).toBe(2);

  // The same content is the same photo.
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await choose(page, 'white-xy.dng');
  await expect(page.getByText('這張修過，接著上次的步驟')).toBeVisible();
  expect((await historyOf(page)).current).toBe(2);

  await page.getByRole('button', { name: '完成', exact: true }).click();

  // Only the build has a list of its files, which is stored in the background.
  if (process.env.ANTHOTYPE_TEST_BUILD) {
    await page.waitForFunction(() => window.__anthotype.isOfflineReady());
    const decoders = () =>
      page.evaluate(async () => {
        const names = await caches.keys();
        const stored = await Promise.all(
          names.map(async (name) => (await caches.open(name)).keys()),
        );
        return stored.flat().filter(({ url }) => url.includes('web-heic_bg')).length;
      });
    // Nobody has opened a HEIC so far. It stays here from the first one on.
    expect(await decoders()).toBe(0);
    expect((await choose(page, 'photo.heic')).photo?.kind).toBe('image');
    expect(await decoders()).toBe(1);
    await waitUntilStored(page);
    await page.goto('about:blank');
    await context.setOffline(true);
    await open(page, 'webgl2');
    await photo.click();
    await waitUntilIdle(page);
    expect((await historyOf(page)).current).toBe(2);
    await page.goBack();
    await page.getByRole('button', { name: 'photo.heic' }).click();
    await waitUntilIdle(page);
    expect((await getState(page)).photo?.kind).toBe('image');
    await page.goBack();
    // Its hash and the export have not been used on this page yet.
    await choose(page, 'neutral.dng');
    await (await slider(page, '曝光')).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await waitUntilStored(page);
    await page.getByRole('button', { name: '匯出' }).click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('dialog').getByRole('button', { name: '匯出' }).click();
    await downloading;
    await page.getByRole('dialog').getByRole('button', { name: '完成' }).click();
    await context.setOffline(false);
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '選取' }).click();
    await page.getByRole('button', { name: 'neutral.dng' }).click();
    await page.getByRole('button', { name: 'photo.heic' }).click();
    await page.getByRole('button', { name: '刪除' }).click();
    await expect(page.getByRole('button', { name: 'neutral.dng' })).toBeHidden();
  }

  // Deleted photos come back with everything, until the page is closed.
  await page.getByRole('button', { name: '選取' }).click();
  await page.goBack();
  await expect(page.getByRole('heading', { name: '裝置上的照片' })).toBeVisible();
  const remove = async () => {
    await page.getByRole('button', { name: '選取' }).click();
    await photo.click();
    await page.getByRole('button', { name: '刪除' }).click();
    await expect(page.getByText('已刪除 1 張')).toBeVisible();
    await expect(photo).toBeHidden();
  };
  await remove();
  expect(await originalsOf(page)).toBe(1);
  await page.getByRole('button', { name: '復原' }).click();
  await expect.poll(widthOfThumbnail).toBe(96);
  await photo.click();
  await waitUntilIdle(page);
  expect((await historyOf(page)).current).toBe(2);
  await page.goBack();
  await remove();
  await page.reload();
  await expect(page.getByText('選一張照片開始')).toBeVisible();
  await expect.poll(() => originalsOf(page)).toBe(0);
});
