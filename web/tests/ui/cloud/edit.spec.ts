// From a photo of the library to one that is edited, and back. What can go
// wrong is in the unit tests, see web/src/library/edit-session.test.ts. This is
// about the network, the storage and the screen of a real browser.
import type { Page } from '@playwright/test';
import { logIn, test } from '../../cloud.ts';
import { expect, getState, openMenu, slider } from '../../fixtures.ts';
import { drawJpeg, importFiles, makeDng, openEmpty, waitUntilSafe } from '../../photos.ts';

const one = (page: Page) => page.getByRole('region', { name: '照片', exact: true });
const button = (page: Page, name: string) => one(page).getByRole('button', { name, exact: true });
const waitUntilEditing = (page: Page) =>
  page.waitForFunction(() => {
    const { photo, busy } = window.__anthotype?.getState() ?? {};
    return photo && !busy && window.__anthotype.isStored();
  });

/** On a phone, they lie over everything else. */
async function closeSteps(page: Page) {
  const dialog = page.getByRole('dialog', { name: '步驟' });
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}
async function addStep(page: Page) {
  await closeSteps(page);
  await (await slider(page, '曝光')).focus();
  await page.keyboard.press('Shift+ArrowRight');
}
/** Above the steps, which a phone only shows when someone asks for them. */
async function syncLine(page: Page) {
  const line = page.locator('#sync');
  const steps = page.getByRole('button', { name: '步驟', exact: true });
  if ((await steps.isVisible()) && !(await line.isVisible())) await steps.click();
  return line;
}

/** What this browser has stored about edited photos. */
const keptOn = (page: Page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle('edited-originals');
    let files = 0;
    for await (const _ of folder.keys()) files++;
    const opening = indexedDB.open('anthotype-edits');
    await new Promise((resolve) => (opening.onsuccess = resolve));
    const counting = opening.result.transaction('photos').objectStore('photos').count();
    await new Promise((resolve) => (counting.onsuccess = resolve));
    opening.result.close();
    return { files, records: counting.result };
  });

const thumbnail = (page: Page) => page.locator('main [data-photo] img').first();
async function backToLibrary(page: Page) {
  await closeSteps(page);
  await button(page, '完成').click();
  await button(page, '回到圖庫').click();
}

test(
  'a photo of the library is downloaded, edited and exported',
  { tag: '@both' },
  async ({ page, browser, baseURL, viewport, hasTouch, isMobile }) => {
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
    await page.route(/\/api\/files\/[0-9a-f]{64}$/, async (route) => {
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

    // Another browser with the same login goes on with the step of this one.
    await addStep(page);
    await expect(await syncLine(page)).toHaveText('已同步');
    const context = await browser.newContext({
      ...{ baseURL, viewport, hasTouch, isMobile, serviceWorkers: 'block' },
      // Not what the page has stored, because this is another device.
      storageState: { cookies: await page.context().cookies(), origins: [] },
    });
    const other = await context.newPage();
    await other.goto('./');
    await expect(thumbnail(other)).toHaveAttribute('src', /^\/api/);
    const original = (await thumbnail(other).getAttribute('src')) ?? '';
    await other.locator('main [data-photo]').first().click();
    await button(other, '修圖').click();
    await waitUntilEditing(other);
    expect((await getState(other)).history.steps).toHaveLength(2);

    // Without a network, it is only stored there. Then both have edited it.
    await context.setOffline(true);
    await addStep(other);
    await expect(await syncLine(other)).toHaveText('等網路，先存在這裡');
    await addStep(page);
    await expect(await syncLine(page)).toHaveText('已同步');
    await context.setOffline(false);
    await expect(other.getByText(/^另一台(手機|電腦)也改過這張，兩邊的步驟都留著$/)).toBeVisible();
    await closeSteps(other);
    await other.getByRole('button', { name: '看步驟' }).click();
    await expect(await syncLine(other)).toHaveText('已同步');
    await expect(other.getByText('分開修之前')).toBeVisible();
    expect((await getState(other)).history.steps).toHaveLength(4);

    // The library shows what came of it, on both.
    await backToLibrary(other);
    await expect(thumbnail(other)).not.toHaveAttribute('src', original);
    // Until the cloud has it, it comes from this device.
    await expect(thumbnail(other)).not.toHaveAttribute('src', /^blob:/);
    const edited = (await thumbnail(other).getAttribute('src')) ?? '';
    await backToLibrary(page);
    await page.reload();
    await expect(thumbnail(page)).toHaveAttribute('src', edited);
    await expect(thumbnail(page)).toHaveJSProperty('complete', true);
    // Without its edits, it is the original one again.
    await thumbnail(page).click();
    await edit.click();
    await waitUntilEditing(page);
    if (hasTouch) await syncLine(page);
    await page.getByRole('button', { name: hasTouch ? '重設成沒有修圖' : '重設' }).click();
    await backToLibrary(page);
    await expect(thumbnail(page)).toHaveAttribute('src', original);
    await context.close();

    // The originals can go, and come back with all steps.
    const menu = page.getByRole('dialog', { name: '選單' });
    const kept = menu.getByRole('button', { name: /^留在這台裝置的原檔/ });
    await openMenu(page);
    await expect(kept).toHaveText(/2 張，\d+ KB$/);
    await kept.click();
    await page.getByRole('button', { name: '清掉', exact: true }).click();
    await expect(page.getByText(/^清掉 2 張，空出 \d+ KB$/)).toBeVisible();
    expect(await keptOn(page)).toMatchObject({ files: 0, records: 2 });
    const downloads = originals.length;
    await thumbnail(page).click();
    await edit.click();
    await waitUntilEditing(page);
    expect(originals).toHaveLength(downloads + 1);
    const { steps } = (await getState(page)).history;
    expect(steps.length).toBeGreaterThan(3);
    expect(await keptOn(page)).toMatchObject({ files: 1 });

    // After a logout, nothing of them is here, and the next login brings them back.
    await backToLibrary(page);
    await openMenu(page);
    await menu.getByRole('button', { name: '登出' }).click();
    await page.getByRole('button', { name: '用 passkey 登入' }).click();
    await expect(thumbnail(page)).toBeVisible();
    expect(await keptOn(page)).toEqual({ files: 0, records: 0 });
    await thumbnail(page).click();
    await edit.click();
    await waitUntilEditing(page);
    expect((await getState(page)).history.steps).toHaveLength(steps.length);
  },
);
