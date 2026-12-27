import type { Page } from '@playwright/test';
import {
  expireSessions,
  fillCloud,
  logIn,
  losePart,
  retryInVain,
  test,
  withDatabase,
} from '../../cloud.ts';
import { expect, openMenu } from '../../fixtures.ts';

const photos = (page: Page) => page.locator('main button[data-photo]');
const photo = (page: Page, id: string | undefined) => page.locator(`[data-photo="${id}"]`);
const state = (page: Page) => page.evaluate(() => window.__library.getState());
const waitUntilRefreshed = (page: Page) =>
  page.waitForFunction(() => {
    const state = window.__library?.getState();
    return state && state.photos !== null && !state.isRefreshing;
  });

async function open(page: Page) {
  await page.goto('./');
  await waitUntilRefreshed(page);
}

/** What the browser does when someone comes back to the tab. */
async function comeBack(page: Page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await waitUntilRefreshed(page);
}

const scrollTo = async (page: Page, part: number) => {
  await page.locator('main').evaluate((main, part) => {
    main.scrollTop = (main.scrollHeight - main.clientHeight) * part;
  }, part);
  // The next frame draws it.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
};

/** The first photo with a thumbnail that is completely on the screen, and where it is. */
const topPhoto = (page: Page) =>
  page.locator('main').evaluate((main) => {
    const { top } = main.getBoundingClientRect();
    const all = [...main.querySelectorAll<HTMLElement>('[data-photo]:has(img:not([hidden]))')].map(
      (element) => ({
        id: element.dataset.photo as string,
        top: Math.round(element.getBoundingClientRect().top - top),
        left: element.getBoundingClientRect().left,
      }),
    );
    return all
      .filter((photo) => photo.top >= 0)
      .toSorted((a, b) => a.top - b.top || a.left - b.left)[0] as { id: string; top: number };
  });

test('shows the photos by day, in their shape and in three sizes', async ({ page, hasTouch }) => {
  const library = await fillCloud({ photos: 1200 });
  await logIn(page);
  await open(page);
  await expect(page.getByText('1,200 張')).toBeVisible();
  // Taken on the same day in the made-up library, and nothing was after it.
  const newest = library.photos.at(-1);
  await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText(
    new Intl.DateTimeFormat('zh-TW', { timeZone: 'UTC', dateStyle: 'long' })
      .format(newest?.takenAt)
      .replace(/(\d+)年(\d+)月(\d+)日/, '$1 年 $2 月 $3 日 週') +
      '日一二三四五六'[new Date(newest?.takenAt ?? 0).getUTCDay()],
  );
  await expect(photo(page, newest?.id)).toBeVisible();

  const ratios = new Map(library.photos.map(({ id, ratio }) => [id, (ratio ?? 1333) / 1000]));
  const checkShapes = async () => {
    const boxes = await photos(page).evaluateAll((elements) =>
      elements.map((element) => ({
        id: element.dataset.photo as string,
        width: (element as HTMLElement).offsetWidth,
        height: (element as HTMLElement).offsetHeight,
      })),
    );
    for (const { id, width, height } of boxes) {
      // Whole pixels, so an edge may be half a pixel off on both sides.
      expect(Math.abs(width - height * (ratios.get(id) ?? 0))).toBeLessThan(4);
    }
    return Math.max(...boxes.map(({ height }) => height));
  };
  const choose = async (size: string) => {
    await openMenu(page);
    await page.getByRole('button', { name: size, exact: true }).click();
    return checkShapes();
  };
  const small = await choose('小');
  const medium = await choose('中');
  const large = await choose('大');
  expect(medium).toBeGreaterThan(small * 1.2);
  expect(large).toBeGreaterThan(medium * 1.2);
  // The choice stays.
  await page.reload();
  await waitUntilRefreshed(page);
  expect(await checkShapes()).toBe(large);
  await openMenu(page);
  await expect(page.getByRole('button', { name: '大', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  if (hasTouch) return;
  // The photo at the top stays there when the window gets another width.
  await page.keyboard.press('Escape');
  await scrollTo(page, 0.5);
  const before = await topPhoto(page);
  await page.setViewportSize({ width: 1100, height: 820 });
  await expect.poll(async () => photo(page, before.id).isVisible()).toBe(true);
  const box = await photo(page, before.id).boundingBox();
  expect(box?.y).toBeLessThan(400);
});

test('an empty library says what it is for', async ({ page }) => {
  await logIn(page);
  await open(page);
  await expect(page.getByRole('heading', { name: '還沒有照片' })).toBeVisible();
  await expect(page.getByRole('slider')).toHaveCount(0);
});

test(
  'says when the photos cannot be loaded, and tries again',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 20 });
    await logIn(page);
    let answer: () => void = () => {};
    const wait = new Promise<void>((resolve) => (answer = resolve));
    await page.route('**/api/photos', async (route) => {
      await wait;
      await route.fulfill({
        status: 503,
        json: { error: { code: 'DATABASE_FAILED', stage: 'api', message: '' } },
      });
    });
    await page.goto('./');
    await expect(page.getByRole('status')).toHaveText('載入中…');
    answer();
    await expect(page.getByRole('alert')).toContainText('雲端資料庫沒有回應');
    await page.unroute('**/api/photos');
    await page.getByRole('button', { name: '再試一次' }).click();
    await expect(photos(page)).toHaveCount(20);
  },
);

test(
  'without a network, it shows what it knows and goes on later',
  { tag: '@once' },
  async ({ page, context }) => {
    await fillCloud({ photos: 60 });
    await logIn(page);
    await open(page);
    await context.setOffline(true);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const problem = page.getByRole('button', { name: '沒有連線' });
    await expect(problem).toBeVisible();
    await expect(photos(page).first()).toBeVisible();
    await context.setOffline(false);
    // The browser says that the network is back.
    await expect(problem).toBeHidden();
  },
);

test(
  'a request that was lost just before the network came back is sent again',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 60 });
    await logIn(page);
    await open(page);
    let requests = 0;
    const { promise: lost, resolve: lose } = Promise.withResolvers<void>();
    await page.route('**/api/photos/changes*', async (route) => {
      requests++;
      if (requests > 1) return route.continue();
      await lost;
      return route.abort('internetdisconnected');
    });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => requests).toBe(1);
    await page.evaluate(() => dispatchEvent(new Event('online')));
    lose();
    await expect.poll(() => requests).toBe(2);
    await expect(page.getByRole('button', { name: '沒有連線' })).toBeHidden();
  },
);

test(
  'coming back fetches the changes, and nothing on the screen moves',
  { tag: '@once' },
  async ({ page }) => {
    const { photos: made } = await fillCloud({ photos: 1200 });
    await logIn(page);
    await open(page);
    await scrollTo(page, 0.6);
    const before = await topPhoto(page);
    const [removed, updated] = [made.at(-2), made.at(-3)];
    const added = '99999999-0000-4000-8000-000000000001';
    withDatabase((database) => {
      const { photos: amount } = database
        .prepare('SELECT max(change) AS photos FROM photos')
        .get() as { photos: number };
      database
        .prepare('UPDATE photos SET deleted = 1, change = ? WHERE id = ?')
        .run(amount + 1, removed?.id ?? '');
      database
        .prepare('UPDATE photos SET waiting = 0, change = ? WHERE id = ?')
        .run(amount + 2, updated?.id ?? '');
      database
        .prepare(
          `INSERT INTO photos (id, change, name, shot, taken_at, taken_by_camera, displayable, waiting)
         VALUES (?, ?, 'IMG_9.HEIC', 'IMG_9', ?, 1, 0, 1)`,
        )
        .run(added, amount + 3, Date.UTC(2027, 0, 5, 9, 7));
      database.prepare('UPDATE library SET last_change = ?').run(amount + 3);
    });
    await comeBack(page);
    expect((await state(page)).photos).toBe(1200);
    expect(await topPhoto(page)).toEqual(before);
    await scrollTo(page, 0);
    await expect(photo(page, added)).toHaveAccessibleName(
      '2027 年 1 月 5 日 週二 09:07，IMG_9.HEIC，不能顯示，還沒備份',
    );
    // It has no thumbnail, so it shows what it is.
    await expect(photo(page, added)).toHaveText('IMG_9.HEIC');
    await expect(photo(page, removed?.id)).toHaveCount(0);
    await expect(photo(page, updated?.id)).not.toHaveAccessibleName(/還沒備份/);
  },
);

test(
  'a database that was put back makes the list start over',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 300 });
    await logIn(page);
    await open(page);
    withDatabase((database) => {
      database.exec(`UPDATE library SET library_id = 'another', last_change = 9`);
      database.exec('DELETE FROM files WHERE photo_id IN (SELECT id FROM photos WHERE change > 9)');
      database.exec('DELETE FROM photos WHERE change > 9');
    });
    await comeBack(page);
    expect((await state(page)).photos).toBe(9);
    await expect(photos(page)).toHaveCount(9);
    await page.reload();
    await waitUntilRefreshed(page);
    expect((await state(page)).photos).toBe(9);
  },
);

test(
  'photos that arrive later do not move the ones on the screen',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 4000 });
    await logIn(page);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/photos?before=*', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto('./');
    await page.waitForFunction(() => window.__library?.getState().photos === 500);
    // The height already has room for the others, and the rail knows all years.
    const height = () => page.locator('main').evaluate((main) => main.scrollHeight);
    const early = await height();
    const rail = page.getByRole('slider', { name: '年月' });
    await rail.focus();
    await page.keyboard.press('End');
    await expect(rail).toHaveAttribute('aria-valuetext', /^20(0\d|1\d) 年 \d+ 月$/);
    const last = (await rail.getAttribute('aria-valuetext')) ?? '';
    await scrollTo(page, 0.5);
    // The rail follows with the next frame.
    await expect(rail).not.toHaveAttribute('aria-valuetext', last);
    const month = await rail.getAttribute('aria-valuetext');
    // It says so, even in the middle of a month that is higher than the screen.
    const texts = page.getByText(/張，載入中…$/);
    const isShown = (elements: Element[]) =>
      elements.some((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        return top > 50 && bottom < innerHeight;
      });
    await expect.poll(() => texts.evaluateAll(isShown)).toBe(true);
    release();
    await waitUntilRefreshed(page);
    expect((await state(page)).missing).toBe(0);
    await expect(photos(page).first()).toBeVisible();
    expect(await rail.getAttribute('aria-valuetext')).toBe(month);
    expect(Math.abs((await height()) / early - 1)).toBeLessThan(0.3);
  },
);

test(
  'a second visit goes on where the first list was interrupted',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 4000 });
    await logIn(page);
    await page.route('**/api/photos?before=*', (route) => route.abort());
    await page.goto('./');
    await page.waitForFunction(() => window.__library?.getState().error);
    expect((await state(page)).photos).toBe(500);
    await page.unroute('**/api/photos?before=*');
    const lists: string[] = [];
    page.on('request', (request) => {
      if (/\/api\/photos(\?|$)/.test(request.url())) lists.push(request.url());
    });
    await page.reload();
    await waitUntilRefreshed(page);
    expect((await state(page)).photos).toBe(4000);
    expect(lists.every((url) => url.includes('before='))).toBe(true);
  },
);

test('the keyboard goes to every photo and opens it', async ({ page }) => {
  const { photos: made } = await fillCloud({ photos: 1200 });
  const newestFirst = made.toReversed().map(({ id }) => id);
  await logIn(page);
  await open(page);
  // One Tab after the menu.
  await page.getByRole('button', { name: '選單' }).focus();
  await page.keyboard.press('Tab');
  await expect(photo(page, newestFirst[0])).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(photo(page, newestFirst[1])).toBeFocused();
  const start = await photo(page, newestFirst[1]).boundingBox();
  await page.keyboard.press('ArrowDown');
  const below = await page.locator(':focus').boundingBox();
  expect(below?.y).toBeGreaterThan(start?.y ?? 0);
  await page.keyboard.press('ArrowUp');
  await expect(photo(page, newestFirst[1])).toBeFocused();

  await page.keyboard.press('End');
  await expect(photo(page, newestFirst.at(-1))).toBeFocused();
  await expect(photo(page, newestFirst.at(-1))).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('PageUp');
  await page.keyboard.press('PageUp');
  await expect(page.locator(':focus')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Home');
  await expect(photo(page, newestFirst[0])).toBeFocused();
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown');
  await expect(page.locator(':focus')).toBeInViewport({ ratio: 1 });

  // Scrolling away does not lose the place.
  const id = await page.locator(':focus').getAttribute('data-photo');
  await scrollTo(page, 1);
  await expect(photo(page, id ?? '')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const next = newestFirst[newestFirst.indexOf(id ?? '') + 1];
  await expect(photo(page, next)).toBeFocused();
  await expect(photo(page, next)).toBeInViewport({ ratio: 1 });

  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: '照片' })).toBeVisible();
  expect(page.url()).toContain(`#photo=${next}`);
  await page.keyboard.press('Escape');
  await expect(photo(page, next)).toBeFocused();
});

test('going back from a photo returns to the same place', async ({ page }) => {
  await fillCloud({ photos: 1200 });
  await logIn(page);
  await open(page);
  await scrollTo(page, 0.4);
  const { id, top } = await topPhoto(page);
  await photo(page, id).click();
  const one = page.getByRole('region', { name: '照片' });
  await expect(one.getByRole('img')).toBeVisible();
  // What is behind cannot be reached.
  await expect(page.locator('[inert] main')).toBeAttached();
  await page.goBack();
  await expect(one).toBeHidden();
  await expect(photo(page, id)).toBeFocused();
  expect(await topPhoto(page)).toEqual({ id, top, left: expect.any(Number) });
  // An address with a photo opens it, and the button closes it.
  await page.goto(`./#photo=${id}`);
  await page.reload();
  await expect(one.getByRole('img')).toBeVisible();
  await page.getByRole('button', { name: '回到圖庫' }).click();
  await expect(photo(page, id)).toBeFocused();
  await expect(photo(page, id)).toBeInViewport({ ratio: 1 });
  expect(page.url()).not.toContain('#');
});

test('the rail goes to another year by finger and by keyboard', async ({ page, hasTouch }) => {
  await fillCloud({ photos: 3000 });
  await logIn(page);
  await open(page);
  const rail = page.getByRole('slider', { name: '年月' });
  const year = async () => Number((await rail.getAttribute('aria-valuetext'))?.slice(0, 4));
  expect(await year()).toBe(2026);
  const first = (await rail.getAttribute('aria-valuetext')) ?? '';
  await rail.focus();
  await page.keyboard.press('PageDown');
  await expect.poll(year).toBe(2025);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Home');
  await expect.poll(() => rail.getAttribute('aria-valuetext')).toBe(first);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => rail.getAttribute('aria-valuetext')).not.toBe(first);
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => rail.getAttribute('aria-valuetext')).toBe(first);

  const main = await page.locator('main').boundingBox();
  if (!main) throw new Error('no photos');
  if (!hasTouch) {
    // A wide screen has the whole rail to press.
    await page.mouse.click(1350, main.y + main.height * 0.9);
    await expect.poll(year).toBeLessThan(2020);
    return;
  }
  // On a phone, photos next to the handle can still be pressed.
  await page.touchscreen.tap(384, main.y + 200);
  await expect(page.getByRole('region', { name: '照片' })).toBeVisible();
});

test(
  'Page Up and Page Down on the rail go one year, whatever months have photos',
  { tag: '@parked' },
  async ({ page }) => {
    // Over twenty years, so most months have none.
    const { photos: made } = await fillCloud({ photos: 150 });
    const months = [
      ...new Set(made.map(({ takenAt }) => new Date(takenAt).toISOString().slice(0, 7))),
    ].toSorted();
    const newest = months.at(-1) ?? '';
    const yearsFrom = (month: string, years: number) =>
      `${Number(month.slice(0, 4)) + years}${month.slice(4)}`;
    const expected = months.findLast((month) => month <= yearsFrom(newest, -1)) ?? '';
    const back = months.find((month) => month >= yearsFrom(expected, 1));
    // Going back by months with photos would lead elsewhere.
    expect(expected).not.toBe(months.at(-13));
    await logIn(page);
    await open(page);
    const rail = page.getByRole('slider', { name: '年月' });
    const month = async () =>
      (await rail.getAttribute('aria-valuetext'))
        ?.match(/\d+/g)
        ?.map((part) => part.padStart(2, '0'))
        .join('-');
    await expect.poll(month).toBe(newest);
    await rail.focus();
    await page.keyboard.press('PageDown');
    await expect.poll(month).toBe(expected);
    await page.keyboard.press('PageUp');
    await expect.poll(month).toBe(back);
  },
);

const allBackedUp = () =>
  withDatabase((database) => database.exec('UPDATE photos SET waiting = 0'));

test(
  'says that all is backed up only when the server has just confirmed it',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 60 });
    allBackedUp();
    await logIn(page);
    await open(page);
    const safe = page.getByRole('button', { name: '已備份' });
    const unsure = page.getByRole('button', { name: '備份', exact: true });
    await expect(safe).toBeVisible();

    let answer = () => {};
    let held = new Promise<void>((resolve) => (answer = resolve));
    let isBroken = false;
    await page.route('**/api/photos/changes*', async (route) => {
      await held;
      await (isBroken ? route.abort() : route.continue());
    });
    // The list from the last visit is there, but another device may have added photos.
    await page.reload();
    await page.waitForFunction(() => window.__library?.getState().imports.uploading);
    await unsure.click();
    const panel = page.getByRole('dialog', { name: '備份' });
    await expect(panel).toContainText('正在確認圖庫裡的照片');
    await page.keyboard.press('Escape');
    answer();
    await expect(safe).toBeVisible();

    isBroken = true;
    await comeBack(page);
    await unsure.click();
    await expect(panel).toContainText('不能確認');
    await expect(panel).not.toContainText('都備份好了');
    await page.keyboard.press('Escape');
    isBroken = false;
    held = Promise.resolve();
    await page.getByRole('button', { name: '沒有連線' }).click();
    await expect(safe).toBeVisible();
  },
);

test(
  'photos that wait on another device count, whatever waits here',
  { tag: '@once' },
  async ({ page }) => {
    const { photos: made } = await fillCloud({ photos: 60 });
    allBackedUp();
    withDatabase((database) =>
      database.prepare('UPDATE photos SET waiting = 1 WHERE id = ?').run(made[0]?.id ?? ''),
    );
    await logIn(page);
    await open(page);
    // This one is in the cloud by now, and the page still looks after it.
    const mine = made.at(-1);
    await page.evaluate(
      ({ id, takenAt }) =>
        window.__library.setLocal([
          {
            ...{ id, takenAt, ratio: 1.5, color: 0, name: 'P1.JPG' },
            displayable: true,
            thumbnail: null,
            state: 'waiting',
          },
        ]),
      { id: mine?.id ?? '', takenAt: mine?.takenAt ?? 0 },
    );
    await expect(page.getByRole('button', { name: '1 張未備份' })).toBeVisible();
  },
);

for (const [chunk, button, dialog] of [
  ['LibraryMenu', '選單', '選單'],
  ['CloudPanel', '已備份', '備份'],
] as const) {
  test(
    `${chunk} can be asked for again when it did not load`,
    { tag: '@parked' },
    async ({ page }) => {
      await fillCloud({ photos: 60 });
      allBackedUp();
      await logIn(page);
      const findPart = await losePart(page, chunk);
      await open(page);
      const problem = page.getByRole('alert');
      await page.getByRole('button', { name: button }).click();
      await expect(problem).toContainText('程式沒有載入');
      await retryInVain(page, page.getByRole('button', { name: '再試一次' }));
      await expect(problem).toContainText('程式沒有載入');
      await expect(photos(page).first()).toBeVisible();
      await page.getByRole('button', { name: '關閉' }).click();
      await expect(problem).toHaveCount(0);
      await page.getByRole('button', { name: button }).click();
      await expect(problem).toBeVisible();
      await findPart();
      await page.getByRole('button', { name: '再試一次' }).click();
      // Some browsers can only load it after the page has opened again.
      const opened = page.getByRole('dialog', { name: dialog });
      await expect(async () => {
        if (!(await opened.isVisible())) {
          await page.getByRole('button', { name: button }).click({ timeout: 1000 });
        }
        await expect(opened).toBeVisible({ timeout: 1000 });
      }).toPass();
      await expect(problem).toHaveCount(0);
    },
  );
}

test(
  'trying again opens the page again when a part is gone for good',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 60 });
    await logIn(page);
    // As after a deployment, when the page has the names of the old files.
    await page.route('**/LibraryMenu*', (route) => route.fulfill({ status: 404 }));
    await open(page);
    await page.getByRole('button', { name: '選單' }).click();
    await expect(page.getByRole('alert')).toContainText('程式沒有載入');
    const opensAgain = page.waitForEvent('load');
    await page.getByRole('button', { name: '再試一次' }).click();
    await opensAgain;
    await page.unroute('**/LibraryMenu*');
    await expect(photos(page).first()).toBeVisible();
  },
);

test(
  'without the program for imports, the page still explains it',
  { tag: '@parked' },
  async ({ page }) => {
    await fillCloud({ photos: 60 });
    await logIn(page);
    const findPart = await losePart(page, 'importer');
    await page.goto('./');
    await page.getByRole('button', { name: '備份有問題' }).click();
    const panel = page.getByRole('dialog', { name: '備份' });
    await expect(panel.getByRole('alert')).toContainText('程式沒有載入');
    await retryInVain(page, panel.getByRole('button', { name: '再試一次' }));
    await expect(panel.getByRole('alert')).toContainText('程式沒有載入');
    await findPart();
    await panel.getByRole('button', { name: '再試一次' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect.poll(async () => (await state(page)).imports.uploading).not.toBeNull();
  },
);

test('photos that leave the screen stop loading', { tag: '@once' }, async ({ page }) => {
  await fillCloud({ photos: 1200 });
  await logIn(page);
  await page.route('**/thumbnail/*', () => {
    // Never answers.
  });
  const cancelled: string[] = [];
  page.on('requestfailed', (request) => cancelled.push(request.url()));
  await open(page);
  const { id } = await topPhoto(page);
  await expect(photo(page, id).locator('img')).toHaveAttribute('src', /thumbnail/);
  await scrollTo(page, 0.9);
  await expect.poll(() => cancelled.some((url) => url.includes(id))).toBe(true);
});

test('photos of this device are between the others', { tag: '@once' }, async ({ page }) => {
  const { photos: made } = await fillCloud({ photos: 100 });
  const known = made.at(-1);
  await logIn(page);
  await open(page);
  await page.evaluate(
    async ({ id, takenAt }) => {
      const canvas = new OffscreenCanvas(30, 20);
      canvas.getContext('2d')?.fillRect(0, 0, 30, 20);
      const local = {
        ...{ ratio: 1.5, color: 0, name: 'IMG_1.DNG', displayable: true },
        ...{ thumbnail: await canvas.convertToBlob(), takenAt },
      };
      window.__library.setLocal([
        { ...local, id, state: 'failed' },
        { ...local, id: '11111111-0000-4000-8000-000000000001', state: 'waiting' },
      ]);
    },
    { id: known?.id ?? '', takenAt: known?.takenAt ?? 0 },
  );
  expect((await state(page)).photos).toBe(101);
  await expect(photo(page, known?.id)).toHaveAccessibleName(/沒有傳上去/);
  const mine = photo(page, '11111111-0000-4000-8000-000000000001');
  await expect(mine).toHaveAccessibleName(/還沒備份/);
  await expect(mine.locator('img')).toHaveAttribute('src', /^blob:/);

  // Nothing goes away without asking.
  await openMenu(page);
  await page.getByRole('button', { name: '登出' }).click();
  await expect(page.getByRole('alert')).toContainText('還有 2 張照片沒有上傳');
  await page.evaluate(() => window.__library.setLocal([]));
  await expect(photo(page, '11111111-0000-4000-8000-000000000001')).toHaveCount(0);
});

test(
  'an expired login asks over the photos that are already there',
  { tag: '@once' },
  async ({ page }) => {
    await fillCloud({ photos: 100 });
    await logIn(page);
    await open(page);
    // As if the code of the Worker had been used, or it would offer a new setup.
    await page.route('**/api/login', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { state: 'login' } })
        : route.continue(),
    );
    expireSessions();
    await page.reload();
    const dialog = page.getByRole('dialog', { name: '登入已經過期' });
    await expect(dialog).toBeVisible();
    await expect(page.locator('[data-photo]').first()).toBeAttached();
    await dialog.getByRole('button', { name: '用 passkey 登入' }).click();
    await expect(dialog).toBeHidden();
    await waitUntilRefreshed(page);
    expect((await state(page)).error).toBeNull();
  },
);

test('thumbnails that need a new login arrive after it', { tag: '@once' }, async ({ page }) => {
  await fillCloud({ photos: 1200 });
  await logIn(page);
  await open(page);
  expireSessions();
  await scrollTo(page, 0.7);
  await page
    .getByRole('dialog', { name: '登入已經過期' })
    .getByRole('button', { name: '用 passkey 登入' })
    .click();
  const { id } = await topPhoto(page);
  const image = photo(page, id).locator('img');
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
});

test('after the logout, nothing is left on the device or in another tab', async ({
  page,
  context,
}) => {
  await fillCloud({ photos: 100 });
  await logIn(page);
  await open(page);
  const image = page.locator('main img[src]').first();
  await expect
    .poll(() => image.evaluate((i: HTMLImageElement) => i.naturalWidth))
    .toBeGreaterThan(0);
  const url = await image.evaluate((element: HTMLImageElement) => element.src);
  const isCached = () =>
    page.evaluate(
      (url) =>
        fetch(url, { cache: 'only-if-cached', mode: 'same-origin' }).then(
          (response) => response.ok,
          () => false,
        ),
      url,
    );
  expect(await isCached()).toBe(true);
  const other = await context.newPage();
  await open(other);
  await expect(photos(other).first()).toBeVisible();

  await openMenu(page);
  await page.getByRole('button', { name: '登出' }).click();
  const login = page.getByRole('button', { name: '用 passkey 登入' });
  await expect(login).toBeVisible();
  await expect(other.getByRole('button', { name: '用 passkey 登入' })).toBeVisible();
  await expect(photos(other)).toHaveCount(0);
  expect(await isCached()).toBe(false);
  const kept = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('anthotype-library');
      request.onsuccess = () => resolve(request.result);
    });
    const count = database.transaction('library').objectStore('library').count();
    const lists = await new Promise((resolve) => (count.onsuccess = () => resolve(count.result)));
    database.close();
    return { lists, flag: localStorage.getItem('library') };
  });
  expect(kept).toEqual({ lists: 0, flag: null });
  // Everything comes back with the next login.
  await login.click();
  await expect(photos(page).first()).toBeVisible();
  expect((await state(page)).photos).toBe(100);
});

test('the menu leads to the edit page and back', async ({ page }) => {
  await fillCloud({ photos: 10 });
  await logIn(page);
  await open(page);
  await openMenu(page);
  await page.getByRole('link', { name: '修單張照片' }).click();
  await page.waitForFunction(() => window.__anthotype?.getState().busy === false);
  await openMenu(page);
  await page.getByRole('link', { name: '回到圖庫' }).click();
  await expect(photos(page)).toHaveCount(10);
});
