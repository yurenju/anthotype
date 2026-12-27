import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

const shot = 'PXL_20261226_010203456';

/** Writes files into the private folder that stands in for the camera folder. */
const shoot = (page: Page, names: string[]) =>
  page.evaluate(async (names) => {
    const folder = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('Camera', {
      create: true,
    });
    for (const name of names) {
      const writer = await (await folder.getFileHandle(name, { create: true })).createWritable();
      await writer.write('photo');
      await writer.close();
    }
  }, names);

test('new photos are found without choosing the folder again', async ({
  playwright,
  launchOptions,
  baseURL,
  backend,
}, testInfo) => {
  test.skip(backend !== 'webgpu', 'does not use the GPU');
  // A normal profile, because Chromium 153 crashes when a page in a private
  // window, which is what tests get, reads a saved folder back.
  const context = await playwright.chromium.launchPersistentContext(
    testInfo.outputPath('profile'),
    { ...launchOptions, baseURL },
  );
  const page = await context.newPage();
  // The real picker is part of the browser, which a test cannot reach.
  await page.addInitScript(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('Camera');
  });
  await page.goto('./folder-test.html');
  await expect(page.locator('#status')).toHaveText('還沒選資料夾。');
  await shoot(page, ['PXL_20250101_000000000.jpg']);
  await page.locator('#pick').click();
  await expect(page.locator('#status')).toContainText('裡面有 1 張');
  await expect(page.locator('#files li')).toHaveCount(0);

  await shoot(page, [`${shot}.RAW-01.COVER.jpg`, `${shot}.RAW-02.ORIGINAL.dng`]);
  await page.reload();
  await expect(page.locator('#files li')).toHaveText([/ORIGINAL\.dng/]);
  await page.locator('input[value=jpg]').check();
  await expect(page.locator('#files li')).toHaveText([/COVER\.jpg/]);
  await page.locator('input[value=both]').check();
  await expect(page.locator('#files li')).toHaveCount(2);

  const text = await page.locator('#report').inputValue();
  expect(text).not.toContain(shot);
  const report = JSON.parse(text);
  expect(report.visits).toMatchObject([{ reason: 'open', access: 'granted' }]);
  expect(report.scan).toMatchObject({ jpg: 2, dng: 1, paired: 1, read: { bytes: 5 } });
  expect(report.scan.dngByName).toMatchObject({ '.RAW-02.ORIGINAL.dng found': 1 });
  expect(report.scan.samples).toContainEqual({
    pattern: 'PXL_#.RAW-02.ORIGINAL.dng',
    type: expect.any(String),
    content: 'other',
    bytes: 5,
  });
  expect(report.errors).toEqual([]);
  await context.close();
});
