// From a photo of the library to one that is edited, and back. What can go
// wrong is in the unit tests, see web/src/library/edit-session.test.ts. This is
// about the network, the storage and the screen of a real browser.
import type { Page } from '@playwright/test';
import { logIn, test } from '../../cloud.ts';
import { expect, getState, slider } from '../../fixtures.ts';
import { drawJpeg, importFiles, makeDng, openEmpty, waitUntilSafe } from '../../photos.ts';

const one = (page: Page) => page.getByRole('region', { name: '照片', exact: true });
const button = (page: Page, name: string) => one(page).getByRole('button', { name, exact: true });
const waitUntilEditing = (page: Page) =>
  page.waitForFunction(() => {
    const { photo, busy } = window.__anthotype?.getState() ?? {};
    return photo && !busy && window.__anthotype.isStored();
  });

test(
  'a photo of the library is downloaded, edited and exported',
  { tag: '@both' },
  async ({ page, hasTouch }) => {
    await logIn(page);
    await openEmpty(page);
    const at = (minute: string) => ({ capturedAt: `2026:12:24 18:${minute}:00` });
    // The newest first: a RAW, a JPG, and one photo with both.
    await importFiles(page, {
      'PXL_1.RAW-01.COVER.jpg': await drawJpeg(page, { exif: at('10') }),
      'PXL_1.RAW-02.ORIGINAL.dng': makeDng(at('10'), 300_000),
      'IMG_2.jpg': await drawJpeg(page, { left: '#3c3', exif: at('20') }),
      'P3.dng': makeDng(at('30'), 200_000),
    });
    await waitUntilSafe(page);
    const originals: string[] = [];
    let answer: 'wait' | 'fail' | 'send' = 'wait';
    await page.route('**/api/files/*', async (route) => {
      originals.push(route.request().url());
      if (answer === 'send') return route.continue();
      if (answer === 'fail') return route.abort();
    });
    await page.locator('main [data-photo]').last().click();
    const edit = button(page, '修圖');

    await edit.click();
    await expect(one(page).getByText(/^下載原檔 0\.0 \/ 0\.\d MB$/)).toBeVisible();
    await expect(one(page).getByRole('progressbar', { name: '下載原檔' })).toBeVisible();
    await button(page, '取消').click();
    await expect(one(page).getByText(/^下載原檔/)).toBeHidden();
    answer = 'fail';
    await edit.click();
    await expect(one(page).getByRole('alert')).toContainText('沒有網路，不能下載原檔');
    answer = 'send';
    await button(page, '再試一次').click();
    await waitUntilEditing(page);
    await expect(button(page, '完成')).toBeFocused();
    await expect(one(page).locator('#view canvas')).toBeVisible();
    // The RAW, and not the JPG.
    expect((await getState(page)).photo?.model).toBe('Synthetic');

    await (await slider(page, '曝光')).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForFunction(() => window.__anthotype.isStored());
    // A phone asks where to put it, which has its own tests.
    if (!hasTouch) {
      await button(page, '匯出').click();
      const downloading = page.waitForEvent('download');
      await page.getByRole('dialog').getByRole('button', { name: '匯出' }).click();
      expect((await downloading).suggestedFilename()).toMatch(/^PXL_1.*\.jpg$/);
      await page.getByRole('dialog').getByRole('button', { name: '完成' }).click();
    }

    // Both ways back lead to the photo, which has its original now.
    const asked = originals.length;
    answer = 'fail';
    for (const leave of [() => button(page, '完成').click(), () => page.goBack()]) {
      await leave();
      await expect(button(page, '回到圖庫')).toBeVisible();
      await expect(edit).toBeFocused();
      await edit.click();
      await waitUntilEditing(page);
      expect((await getState(page)).history.steps).toHaveLength(3);
    }
    expect(originals).toHaveLength(asked);
    answer = 'send';
    await page.reload();
    await waitUntilEditing(page);
    expect((await getState(page)).history.steps).toHaveLength(3);

    if (hasTouch) {
      await expect(button(page, '上一張')).toHaveCount(0);
      const { width = 0, height = 0 } = (await button(page, '完成').boundingBox()) ?? {};
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
      await button(page, '完成').click();
      await page.keyboard.press('ArrowLeft');
    } else {
      // The next photo only has a JPG, and the one after it is edited at once.
      await button(page, '上一張').click();
    }
    await expect(button(page, '回到圖庫')).toBeVisible();
    await expect(edit).toHaveAttribute('aria-disabled', 'true');
    // It explains itself, so it can be pressed.
    await edit.click({ force: true });
    await expect(page.getByText('只有 JPG 的照片還不能修')).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(edit).toHaveAttribute('aria-disabled', 'false');
    await edit.click();
    await waitUntilEditing(page);
    expect((await getState(page)).history.steps).toHaveLength(1);
  },
);
