// From a photo of the library to one that is edited, and back. What can go
// wrong is in the unit tests, see web/src/library/edit-session.test.ts. This is
// about the network, the storage and the screen of a real browser.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { root } from '../../../../scripts/tools.ts';
import { logIn, test } from '../../cloud.ts';
import { expect, getState, openMenu, slider } from '../../fixtures.ts';
import { drawJpeg, importFiles, makeDng, openAll, openEmpty, waitUntilSafe } from '../../photos.ts';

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

/** Publishes a new version. Returns how to take it back. */
function deployAgain(commit: string): () => void {
  const fileOf = (name: string) => path.join(root, 'web/dist', name);
  const files = ['offline.js', 'version.json'].map(fileOf);
  const before = files.map((file) => readFileSync(file, 'utf8'));
  const write = (texts: string[]) =>
    files.forEach((file, i) => writeFileSync(file, texts[i] ?? ''));
  write([`${before[0]}\n// ${commit}`, JSON.stringify({ commit })]);
  return () => write(before);
}
/** The local server says for a moment that nothing has changed. */
async function waitUntilDeployed(page: Page, commit: string) {
  const read = (name: string) =>
    page.evaluate(async (name) => (await fetch(name, { cache: 'no-cache' })).text(), name);
  for (const name of ['./offline.js', './version.json']) {
    await expect.poll(() => read(name)).toContain(commit);
  }
}

/** A mark can also be taken back while something is said about the original. */
async function expectHintAbove(page: Page, state: Locator) {
  await button(page, '保留').click();
  const hint = one(page).getByRole('status').filter({ hasText: '保留' });
  await expect(hint).toBeVisible();
  const [above, below] = [await hint.boundingBox(), await state.boundingBox()];
  expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThanOrEqual(below?.y ?? 0);
  await button(page, '復原').click();
  await expect(button(page, '保留')).toHaveAttribute('aria-pressed', 'false');
}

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
    await expectHintAbove(page, one(page).locator('[data-step="downloading"]'));
    await button(page, '取消').click();
    await expect(one(page).getByText(/^下載原檔/)).toBeHidden();
    answer = 'fail';
    await edit.click();
    await expect(one(page).getByRole('alert')).toContainText('沒有網路，不能下載原檔');
    await expectHintAbove(page, one(page).getByRole('alert'));
    answer = 'send';
    await button(page, '再試一次').click();
    await waitUntilEditing(page);
    await expect(button(page, '完成')).toBeFocused();
    await expect(one(page).locator('#view canvas')).toBeVisible();
    // The one that was on the screen, and not the RAW.
    expect((await getState(page)).photo?.kind).toBe('image');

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
      // The next photo is edited at once.
      await button(page, '上一張').click();
    }
    // It only has a JPG.
    if (hasTouch) await edit.click();
    // The last one had three steps.
    await page.waitForFunction(() => window.__anthotype.getState().history.steps.length === 1);
    await waitUntilEditing(page);
    await addStep(page);
    await expect(await syncLine(page)).toHaveText('已同步');
    await closeSteps(page);
    await button(page, '完成').click();
    await page.keyboard.press('ArrowLeft');
    await edit.click();
    await waitUntilEditing(page);
    expect((await getState(page)).history.steps).toHaveLength(1);

    // Another browser with the same login goes on with the step of this one.
    await addStep(page);
    await expect(await syncLine(page)).toHaveText('已同步');
    const context = await browser.newContext({
      ...{ baseURL, viewport, hasTouch, isMobile, serviceWorkers: 'allow' },
      // Not what the page has stored, because this is another device.
      storageState: { cookies: await page.context().cookies(), origins: [] },
    });
    const other = await context.newPage();
    await other.goto('./#all');
    await expect(thumbnail(other)).toHaveAttribute('src', /^\/api/);
    const original = (await thumbnail(other).getAttribute('src')) ?? '';
    await other.locator('main [data-photo]').first().click();
    await button(other, '修圖').click();
    await waitUntilEditing(other);
    expect((await getState(other)).history.steps).toHaveLength(2);

    // Without a network, the library still opens there, and so does the photo.
    await other.waitForFunction(() => window.__library.isOfflineReady());
    await other.goto('about:blank');
    await context.setOffline(true);
    await other.goto('./#all');
    await other.locator('main [data-photo]').first().click();
    await button(other, '修圖').click();
    await waitUntilEditing(other);
    expect((await getState(other)).history.steps).toHaveLength(2);
    // What was never needed on this page is here as well.
    if (!hasTouch) {
      await button(other, '匯出').click();
      const downloading = other.waitForEvent('download');
      await other.getByRole('dialog').getByRole('button', { name: '匯出' }).click();
      await downloading;
      await other.getByRole('dialog').getByRole('button', { name: '完成' }).click();
    }
    // The step is only stored there. Then both have edited it.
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

    // A new version comes when someone asks for it, and goes on with the same photo.
    await other.locator('main [data-photo]').nth(1).click();
    await button(other, '修圖').click();
    await waitUntilEditing(other);
    await addStep(other);
    const undeploy = deployAgain('b84e07d');
    try {
      await waitUntilDeployed(other, 'b84e07d');
      await button(other, '選單').click();
      await other.getByRole('button', { name: /^版本/ }).click();
      const update = other
        .getByRole('dialog', { name: '版本' })
        .getByRole('button', { name: '更新' });
      const again = other.waitForEvent('load');
      await update.click();
      await again;
      await waitUntilEditing(other);
      expect((await getState(other)).history.steps).toHaveLength(3);
      expect(await keptOn(other)).toEqual({ files: 2, records: 2 });
    } finally {
      undeploy();
    }
    await context.close();

    // The originals of the two RAWs and the JPG can go, and come back with all steps.
    const menu = page.getByRole('dialog', { name: '選單' });
    const kept = menu.getByRole('button', { name: /^留在這台裝置的原檔/ });
    await openMenu(page);
    await expect(kept).toHaveText(/3 張，\d+ KB$/);
    await kept.click();
    await page.getByRole('button', { name: '清掉', exact: true }).click();
    await expect(page.getByText(/^清掉 3 張，空出 \d+ KB$/)).toBeVisible();
    expect(await keptOn(page)).toMatchObject({ files: 0, records: 3 });
    const downloads = originals.length;
    if (hasTouch) await openAll(page);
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
    if (hasTouch) await openAll(page);
    await expect(thumbnail(page)).toBeVisible();
    expect(await keptOn(page)).toEqual({ files: 0, records: 0 });
    await thumbnail(page).click();
    await edit.click();
    await waitUntilEditing(page);
    expect((await getState(page)).history.steps).toHaveLength(steps.length);
  },
);

const files = (page: Page) => one(page).getByRole('group', { name: '檔案' });
const file = (page: Page, name: string) => files(page).getByRole('button', { name });
const stepsOf = async (page: Page) => (await getState(page)).history.steps.length;
async function switchTo(page: Page, name: 'JPG' | 'RAW') {
  await file(page, name).click();
  await expect(file(page, name)).toHaveAttribute('aria-pressed', 'true');
  await waitUntilEditing(page);
}

test('the JPG and the RAW of a photo are seen and edited side by side', async ({ page }) => {
  await logIn(page);
  await openEmpty(page);
  const exif = { capturedAt: '2026:12:24 18:10:00' };
  await importFiles(page, {
    'PXL_1.jpg': await drawJpeg(page, { exif }),
    'PXL_1.dng': makeDng(exif, 300_000),
  });
  await waitUntilSafe(page);
  const original = await thumbnail(page).getAttribute('src');
  let downloads = 0;
  page.on('request', (request) => {
    if (/\/api\/files\/[0-9a-f]{64}$/.test(request.url())) downloads++;
  });
  await thumbnail(page).click();
  // Looking at the RAW makes its picture, which the cloud gets.
  await expect(file(page, 'JPG')).toHaveAttribute('aria-pressed', 'true');
  const stored = page.waitForResponse(/\/api\/files\/[0-9a-f]{64}\/preview/);
  await file(page, 'RAW').click();
  await expect(file(page, 'RAW')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  expect((await stored).ok()).toBe(true);
  // It is the one that is edited, and its original is here already.
  await button(page, '修圖').click();
  await waitUntilEditing(page);
  await expect(file(page, 'RAW')).toHaveAttribute('aria-pressed', 'true');
  expect((await getState(page)).photo?.kind).toBe('raw');
  expect(downloads).toBe(1);
  await addStep(page);
  await switchTo(page, 'JPG');
  expect((await getState(page)).photo?.kind).toBe('image');
  await addStep(page);
  await addStep(page);
  await switchTo(page, 'RAW');
  expect(await stepsOf(page)).toBe(2);
  await switchTo(page, 'JPG');
  expect(await stepsOf(page)).toBe(3);

  // The library shows the one that was edited last, also after a reload.
  await expect(await syncLine(page)).toHaveText('已同步');
  await backToLibrary(page);
  await expect(thumbnail(page)).toHaveAttribute('src', /^\/api/);
  const jpg = await thumbnail(page).getAttribute('src');
  expect(jpg).not.toBe(original);
  await page.reload();
  await expect(thumbnail(page)).toHaveAttribute('src', jpg ?? '');
  await thumbnail(page).click();
  await button(page, '修圖').click();
  await waitUntilEditing(page);
  await expect(file(page, 'JPG')).toHaveAttribute('aria-pressed', 'true');
  // Without its edits, the RAW is left.
  await page.getByRole('button', { name: '重設' }).click();
  await backToLibrary(page);
  // Until the picture of the reset is drawn, the last one is still there.
  await expect(thumbnail(page)).not.toHaveAttribute('src', jpg ?? '');
  await expect(thumbnail(page)).toHaveAttribute('src', /^\/api/);
  const raw = await thumbnail(page).getAttribute('src');
  expect(raw).not.toBe(original);
  await page.reload();
  await expect(thumbnail(page)).toHaveAttribute('src', raw ?? '');
});
