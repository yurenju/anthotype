// The limits of the spec (#28) with 22,000 photos. Only numbers that do not
// depend on how fast the machine is; the times are printed.
import type { Page } from '@playwright/test';
import { fillCloud, logIn, test } from '../../cloud.ts';
import { expect } from '../../fixtures.ts';
import { waitForList, waitForThumbnails } from '../../large-library.ts';

const THUMBNAIL = /\/api\/photos\/[^/]+\/thumbnail\//;

test.beforeEach(async ({ page }) => {
  await fillCloud({ albums: 150 });
  await logIn(page);
});

const tiles = (page: Page) => page.locator('main button[data-photo]').count();

test('the first thumbnails need at most 700 KB, and the next visit only asks for changes', async ({
  page,
}, info) => {
  const files: string[] = [];
  page.on('request', (request) => files.push(request.url()));
  // The albums page needs less, because it starts with a single cover.
  await page.goto('./#all');
  await waitForThumbnails(page);
  // Everything that was requested before the last thumbnail on the screen was
  // there. The thumbnails next to the screen only start after that.
  const { ms, all } = await page.evaluate(() => {
    const ms = performance.getEntriesByName('first-screen')[0]?.startTime ?? 0;
    const pages = performance.getEntriesByType('navigation') as PerformanceResourceTiming[];
    const files = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const before = files.filter(({ startTime }) => startTime < ms);
    return {
      ms: Math.round(ms),
      all: [...pages, ...before].map(({ name, transferSize }) => ({
        url: name,
        bytes: transferSize,
      })),
    };
  });
  const sum = (files: { bytes: number }[]) => files.reduce((sum, { bytes }) => sum + bytes, 0);
  const total = sum(all);
  const images = all.filter(({ url }) => THUMBNAIL.test(url));
  const imageBytes = sum(images);
  console.log(
    `${info.project.name}, first visit: ${Math.round(total / 1000)} KB in ${ms} ms, ` +
      `${images.length} thumbnails with ${Math.round(imageBytes / 1000)} KB`,
  );
  // Without compression, which Cloudflare adds to the code and the list.
  expect(total).toBeLessThanOrEqual(700_000);
  expect(images.length).toBeGreaterThan(5);
  // As large as real ones, or the limit would mean nothing.
  expect(imageBytes / images.length).toBeGreaterThan(12_000);
  await waitForList(page);
  expect(files.filter((url) => /wasm|decoder|engine/.test(url))).toEqual([]);
  // The next visit begins where this one ends.
  await page.getByRole('button', { name: '所有相簿' }).click();

  const lists: { url: string; bytes: number }[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // The photos are there before the server has said anything.
  await page.route(/\/api\/(photos(\?|$|\/changes)|albums|login)/, async (route) => {
    await held;
    const response = await route.fetch();
    lists.push({ url: route.request().url(), bytes: (await response.body()).length });
    await route.fulfill({ response });
  });
  const start = Date.now();
  // Now the albums page, with the covers of all albums on the screen.
  await page.goto('./', { waitUntil: 'commit' });
  await waitForThumbnails(page);
  console.log(`${info.project.name}, next visit: thumbnails after ${Date.now() - start} ms`);
  expect(lists).toEqual([]);
  release();
  await expect.poll(() => lists.length).toBe(1);
  await page.waitForLoadState('networkidle');
  // The answer also says that the albums are the same.
  expect(lists).toHaveLength(1);
  expect(lists[0]?.url).toContain('/api/photos/changes?');
  expect(lists[0]?.bytes).toBeLessThan(500);
});

test('there are never more than 200 photos in the page, wherever it is', async ({ page }, info) => {
  await page.goto('./#all');
  await waitForList(page);
  for (const size of ['小', '中', '大']) {
    await page.getByRole('button', { name: '選單' }).click();
    await page.getByRole('button', { name: size, exact: true }).click();
    const counts = await page.evaluate(async () => {
      const scroller = document.querySelector('main') as HTMLElement;
      const counts: number[] = [];
      for (let step = 0; step <= 60; step++) {
        const goal = ((scroller.scrollHeight - scroller.clientHeight) * step) / 60;
        scroller.scrollTop = goal;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        counts.push(scroller.querySelectorAll('button[data-photo]').length);
      }
      return counts;
    });
    console.log(
      `${info.project.name}, ${size}: ${Math.min(...counts)} to ${Math.max(...counts)} photos`,
    );
    expect(Math.max(...counts)).toBeLessThanOrEqual(200);
    expect(Math.min(...counts)).toBeGreaterThan(0);
  }
});

test('dragging through the years loads no thumbnails on the way', async ({ page }) => {
  const requests: string[] = [];
  await page.goto('./#all');
  await waitForList(page);
  await waitForThumbnails(page);
  // Until what is next to the screen has arrived too.
  await page.waitForLoadState('networkidle');
  page.on('request', (request) => {
    if (THUMBNAIL.test(request.url())) requests.push(request.url());
  });
  const handle = await page.getByRole('slider', { name: '年月' }).boundingBox();
  const rail = await page.locator('main').boundingBox();
  if (!handle || !rail) throw new Error('no rail');
  const x = handle.x + handle.width / 2;
  await page.mouse.move(x, handle.y + handle.height / 2);
  await page.mouse.down();
  const before = await page.locator('main').evaluate((main) => main.scrollTop);
  await page.mouse.move(x, rail.y + rail.height * 0.7, { steps: 40 });
  const after = await page.locator('main').evaluate((main) => main.scrollTop);
  expect(after - before).toBeGreaterThan(100_000);
  expect(requests).toEqual([]);
  await expect(page.getByText(/^20\d\d 年 \d+ 月$/).last()).toBeVisible();
  await page.mouse.up();
  await waitForThumbnails(page);
  expect(requests.length).toBeLessThanOrEqual(await tiles(page));

  // A filter with a single match has no room to scroll. Without it, they are back.
  const topOf = () => page.locator('main').evaluate((main) => main.scrollTop);
  await page.locator('main button[data-photo]').nth(30).click();
  await page.keyboard.press('p');
  await page.keyboard.press('Escape');
  const top = await topOf();
  expect(top).toBeGreaterThan(100_000);
  await page.getByRole('button', { name: '過濾', exact: true }).click();
  const choices = page.getByRole('dialog', { name: '過濾' });
  await choices.getByRole('button', { name: /^保留/ }).click();
  await expect.poll(() => tiles(page)).toBe(1);
  await choices.getByRole('button', { name: '清除過濾' }).click();
  await expect.poll(topOf).toBeCloseTo(top, -1);
});
