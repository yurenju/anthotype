// One photo in large: opening, switching, zooming, the panels and the way back.
import { readFileSync } from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';
import { expireSessions, fillCloud, logIn, test, withDatabase } from '../../cloud.ts';
import { expect } from '../../fixtures.ts';
import { drawJpeg, makeDng, sha256 } from '../../photos.ts';

const one = (page: Page) => page.getByRole('region', { name: '照片' });
const picture = (page: Page) => one(page).getByRole('img');
const panel = (page: Page, name: string) => one(page).getByRole('region', { name });
const button = (page: Page, name: string) => one(page).getByRole('button', { name, exact: true });
const tile = (page: Page, id: string | undefined) => page.locator(`main [data-photo="${id}"]`);
const state = (page: Page) => page.evaluate(() => window.__library.getState());

const waitUntilRefreshed = (page: Page) =>
  page.waitForFunction(() => {
    const state = window.__library?.getState();
    return state && state.photos !== null && !state.isRefreshing;
  });

/** Made-up photos, the newest first like in the library. */
async function open(page: Page, photos: number) {
  const library = await fillCloud({ photos });
  await logIn(page);
  await page.goto('./');
  await waitUntilRefreshed(page);
  return library.photos.toReversed();
}

const hasPreview = async (page: Page, id: string | undefined) => {
  await expect(picture(page).locator(`img[src*="${id}/preview/"]`)).toBeAttached();
};
const waitForPreviews = (page: Page, amount: number) =>
  page.waitForFunction(
    (amount) =>
      window.__library.getState().previews.filter(({ hasImage }) => hasImage).length === amount,
    amount,
  );

const nextFrame = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));

/** Where the photo is, compared with its place when all of it is shown. */
const boxOf = async (page: Page) => {
  const box = await picture(page).boundingBox();
  if (!box) throw new Error('no photo');
  return box;
};
const stageOf = (page: Page) =>
  picture(page).evaluate((box) => {
    const track = box.closest('[data-current]')?.parentElement as HTMLElement;
    const { x, y, width, height } = track.getBoundingClientRect();
    return { x, y, width, height };
  });

interface Point {
  x: number;
  y: number;
}
/** Real touches, with one or more fingers. */
class Fingers {
  readonly #session: CDPSession;
  private constructor(session: CDPSession) {
    this.#session = session;
  }
  static async of(page: Page) {
    return new Fingers(await page.context().newCDPSession(page));
  }
  async #send(type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) {
    const touchPoints = points.map((point, id) => ({ ...point, id }));
    await this.#session.send('Input.dispatchTouchEvent', { type, touchPoints });
  }
  down = (...points: Point[]) => this.#send('touchStart', points);
  move = (...points: Point[]) => this.#send('touchMove', points);
  up = () => this.#send('touchEnd', []);
  /** `dx` pixels in some steps. */
  async drag(from: Point, dx: number, dy = 0) {
    await this.down(from);
    for (let step = 1; step <= 6; step++) {
      await this.move({ x: from.x + (dx * step) / 6, y: from.y + (dy * step) / 6 });
    }
  }
  async swipe(from: Point, dx: number) {
    await this.drag(from, dx);
    await this.up();
  }
}

test('the thumbnail is there at once, and the preview takes its place without moving it', async ({
  page,
}, info) => {
  const photos = await open(page, 60);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/preview/*', async (route) => {
    await held;
    await route.continue();
  });
  // Several shapes, because the thumbnails of each are rounded in another way.
  const shapes = new Map(photos.slice(0, 30).map((photo) => [photo.ratio, photo]));
  const photo = photos.find(({ ratio }) => ratio === 1500) ?? photos[0];
  await expect
    .poll(() =>
      tile(page, photo?.id)
        .locator('img')
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
  const ms = await page.evaluate(async (id) => {
    const start = performance.now();
    document.querySelector<HTMLElement>(`main [data-photo="${id}"]`)?.click();
    for (;;) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const image = document.querySelector<HTMLImageElement>('[data-current] img');
      if (image?.complete && image.naturalWidth > 0) return Math.round(performance.now() - start);
    }
  }, photo?.id);
  // Only printed: how fast it is depends on the machine.
  console.log(`${info.project.name}: the enlarged thumbnail after ${ms} ms`);
  const before = await boxOf(page);
  const stage = await stageOf(page);
  const filled = Math.max(before.width / stage.width, before.height / stage.height);
  expect(filled).toBeGreaterThan(0.9);
  expect(before.width / before.height).toBeCloseTo(1.5, 2);
  await expect(one(page).getByRole('status')).toHaveText('載入中…');

  release();
  await hasPreview(page, photo?.id);
  expect(await boxOf(page)).toEqual(before);
  await expect(one(page).getByRole('status')).toBeEmpty();
  const sizes = await picture(page)
    .locator('img')
    .evaluateAll((images: HTMLImageElement[]) =>
      images.map((image) => {
        const { x, y, width, height } = image.getBoundingClientRect();
        return { natural: Math.max(image.naturalWidth, image.naturalHeight), x, y, width, height };
      }),
    );
  // Both fill the same box.
  expect(sizes.map(({ natural }) => natural)).toEqual([400, 2560]);
  for (const { natural: _, ...box } of sizes) expect(box).toEqual(before);

  for (const { id, ratio } of shapes.values()) {
    await page.goto(`./#photo=${id}`);
    await hasPreview(page, id);
    const { width, height } = await boxOf(page);
    expect(Math.abs(width / height / ((ratio ?? 0) / 1000) - 1)).toBeLessThan(0.01);
  }
});

test('a finger pulls the next photo onto the screen', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'only with a touchscreen');
  const photos = await open(page, 40);
  await tile(page, photos[1]?.id).click();
  await waitForPreviews(page, 3);
  const fingers = await Fingers.of(page);
  const start = { x: 300, y: 400 };
  await fingers.drag(start, -180);
  await nextFrame(page);
  // Both are visible, side by side, and still the same one is open.
  const [left, right] = await Promise.all([
    boxOf(page),
    page.locator('[data-box]:not([data-current] *)').last().boundingBox(),
  ]);
  expect(left.x).toBeLessThan(-100);
  expect(right?.x).toBeGreaterThan(left.x + 390);
  expect(right?.x).toBeLessThan(390);
  expect(page.url()).toContain(photos[1]?.id);
  await fingers.up();
  await expect.poll(async () => (await boxOf(page)).x).toBeCloseTo(0, 0);
  await hasPreview(page, photos[2]?.id);
  await expect.poll(() => page.url()).toContain(photos[2]?.id);

  // Too short, and it goes back.
  await fingers.drag({ x: 200, y: 400 }, 40);
  await page.waitForTimeout(200);
  await fingers.up();
  await expect.poll(async () => (await boxOf(page)).x).toBeCloseTo(0, 0);
  await hasPreview(page, photos[2]?.id);

  // Quick ones, before the last has come to rest.
  await fingers.swipe({ x: 100, y: 400 }, 120);
  await fingers.swipe({ x: 100, y: 400 }, 120);
  await hasPreview(page, photos[0]?.id);
  // There is nothing before the newest.
  await fingers.swipe({ x: 100, y: 400 }, 200);
  await expect.poll(async () => (await boxOf(page)).x).toBeCloseTo(0, 0);
  await hasPreview(page, photos[0]?.id);
});

test('keys and buttons switch, up to both ends', async ({ page, hasTouch }) => {
  const photos = await open(page, 5);
  await tile(page, photos[3]?.id).click();
  await page.keyboard.press('ArrowRight');
  await hasPreview(page, photos[4]?.id);
  await page.keyboard.press('ArrowRight');
  await expect(picture(page)).toHaveAccessibleName(/週/);
  await hasPreview(page, photos[4]?.id);
  if (hasTouch) {
    await expect(button(page, '下一張')).toBeHidden();
    return;
  }
  const next = button(page, '下一張');
  const previous = button(page, '上一張');
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await previous.click();
  await hasPreview(page, photos[3]?.id);
  for (let i = 3; i > 0; i--) await previous.click();
  await hasPreview(page, photos[0]?.id);
  // Pressing it again changes nothing, and the focus stays for the keyboard.
  await expect(previous).toHaveAttribute('aria-disabled', 'true');
  await previous.click({ force: true });
  await expect(previous).toBeFocused();
  await expect(next).toHaveAttribute('aria-disabled', 'false');
  await expect.poll(() => page.url()).toContain(photos[0]?.id);
  // They are close to the edges, in the middle.
  const box = await previous.boundingBox();
  expect(box?.x).toBeLessThan(20);
});

test(
  'only this photo and the ones next to it are loaded, and passed ones are cancelled',
  { tag: '@once' },
  async ({ page }) => {
    const photos = await open(page, 60);
    const idOf = (url: string) => /photos\/([^/]+)/.exec(url)?.[1] ?? '';
    const asked: string[] = [];
    const cancelled: string[] = [];
    const details: string[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (url.includes('/preview/')) asked.push(idOf(url));
      else if (/photos\/[^/]+-[^/]+$/.test(url)) details.push(idOf(url));
      expect(url).not.toContain('/api/files/');
    });
    page.on('requestfailed', (request) => {
      if (request.url().includes('/preview/')) cancelled.push(idOf(request.url()));
    });
    await tile(page, photos[4]?.id).click();
    await waitForPreviews(page, 3);
    // The open one first. The others come together, in any order.
    expect(asked[0]).toBe(photos[4]?.id);
    expect(new Set(asked.slice(1))).toEqual(new Set([photos[3]?.id, photos[5]?.id]));
    await page.waitForLoadState('networkidle');
    expect(asked).toHaveLength(3);
    // What is there already is not asked for again.
    await page.keyboard.press('ArrowRight');
    await hasPreview(page, photos[5]?.id);
    await waitForPreviews(page, 3);
    expect(asked.slice(3)).toEqual([photos[6]?.id]);
    const kept = (await state(page)).previews.map(({ id }) => id);
    expect(new Set(kept)).toEqual(new Set([4, 5, 6].map((i) => photos[i]?.id)));

    // From now on, no preview arrives.
    asked.length = 0;
    details.length = 0;
    await page.route('**/preview/*', () => {});
    const passed = photos[7]?.id ?? '';
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => asked).toContain(passed);
    // Someone holds the key.
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => cancelled).toContain(passed);
    const last = photos[26]?.id ?? '';
    await expect.poll(() => asked.at(-1)).toBe(last);
    // Almost nothing was asked for on the way.
    expect(new Set(asked).size).toBeLessThan(8);
    expect(new Set(details).size).toBeLessThan(8);
    expect((await state(page)).previews).toHaveLength(1);

    await page.keyboard.press('Escape');
    await expect(one(page)).toBeHidden();
    await expect.poll(() => cancelled).toContain(last);
    expect((await state(page)).previews).toEqual([]);
  },
);

test('a wheel, two fingers and a double tap zoom, and dragging has limits', async ({
  page,
  hasTouch,
}) => {
  const photos = await open(page, 20);
  const index = photos.findIndex(({ ratio }, i) => i > 0 && ratio === 1500);
  await tile(page, photos[index]?.id).click();
  await hasPreview(page, photos[index]?.id);
  const fitted = await boxOf(page);
  const stage = await stageOf(page);
  const at = { x: fitted.x + fitted.width * 0.75, y: fitted.y + fitted.height * 0.25 };
  /** Which part of the photo is there, from 0 to 1. */
  const partAt = async ({ x, y }: Point) => {
    const box = await boxOf(page);
    return [(x - box.x) / box.width, (y - box.y) / box.height];
  };
  const expectPart = async (point: Point, [x, y]: number[]) => {
    const part = await partAt(point);
    expect(part[0]).toBeCloseTo(x ?? 0, 1);
    expect(part[1]).toBeCloseTo(y ?? 0, 1);
  };

  if (hasTouch) {
    const fingers = await Fingers.of(page);
    const around = (distance: number) => [
      { x: at.x - distance, y: at.y },
      { x: at.x + distance, y: at.y },
    ];
    await fingers.down(...around(30));
    for (const distance of [40, 60, 75, 90]) await fingers.move(...around(distance));
    await fingers.up();
    expect((await boxOf(page)).width / fitted.width).toBeCloseTo(3, 0);
    expect((await partAt(at))[0]).toBeCloseTo(0.75, 1);
    // It is moved now, and not switched.
    await fingers.swipe({ x: 300, y: 400 }, -3000);
    expect((await boxOf(page)).x).toBeLessThan(0);
    const { x, width } = await boxOf(page);
    expect(x + width).toBeCloseTo(stage.x + stage.width, 0);
    expect(page.url()).toContain(photos[index]?.id);
    // Two taps show all of it again, and then zoom in.
    const tap = async (point: Point) => {
      await fingers.down(point);
      await fingers.up();
      await fingers.down(point);
      await fingers.up();
    };
    await tap(at);
    expect(await boxOf(page)).toEqual(fitted);
    await tap(at);
    expect((await boxOf(page)).width / fitted.width).toBeGreaterThan(2);
    // Up and down, there is hardly more of it than fits.
    expect((await partAt(at))[0]).toBeCloseTo(0.75, 1);
  } else {
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -500);
    expect((await boxOf(page)).width / fitted.width).toBeCloseTo(2.1, 1);
    await expectPart(at, [0.75, 0.25]);
    // Fingers on a trackpad.
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -20);
    await page.keyboard.up('Control');
    expect((await boxOf(page)).width / fitted.width).toBeGreaterThan(2.4);
    await page.mouse.down();
    await page.mouse.move(at.x - 3000, at.y - 3000, { steps: 4 });
    await page.mouse.up();
    const moved = await boxOf(page);
    expect(moved.x + moved.width).toBeCloseTo(stage.x + stage.width, 0);
    expect(moved.y + moved.height).toBeCloseTo(stage.y + stage.height, 0);
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, 9000);
    expect(await boxOf(page)).toEqual(fitted);
    await page.mouse.dblclick(at.x, at.y);
    expect((await boxOf(page)).width / fitted.width).toBeGreaterThan(2);
    await expectPart(at, [0.75, 0.25]);
  }
  // The next one starts with all of it, and so does this one.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.url()).toContain(photos[index]?.id);
  expect(await boxOf(page)).toEqual(fitted);
});

test('the panel lists what is known about the photo and its files', async ({ page, hasTouch }) => {
  const photos = await open(page, 80);
  // From a phone, with a JPEG and a RAW, long backed up.
  const files = withDatabase((database) =>
    database
      .prepare(
        `SELECT photo_id, name, size FROM files WHERE photo_id IN (
           SELECT photo_id FROM files WHERE stored_at IS NOT NULL
           GROUP BY photo_id HAVING count(*) = 2
         ) ORDER BY captured_at DESC, name`,
      )
      .all(),
  ) as { photo_id: string; name: string; size: number }[];
  const id = files[0]?.photo_id ?? '';
  const photo = photos.find((photo) => photo.id === id);
  await page.goto(`./#photo=${id}`);
  await button(page, '資訊').click();
  const facts = panel(page, '資訊');
  const taken = new Date(photo?.takenAt ?? 0);
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${taken.getUTCFullYear()} 年 ${taken.getUTCMonth() + 1} 月 ${taken.getUTCDate()} 日`;
  await expect(facts).toContainText(day);
  await expect(facts).toContainText(`${two(taken.getUTCHours())}:${two(taken.getUTCMinutes())}`);
  await expect(facts).toContainText('Example Phone 10');
  await expect(facts).toContainText('1/125 秒 · f/1.7 · ISO 64 · 6.9 mm（等效 25 mm）');
  await expect(facts).not.toContainText('鏡頭');
  await expect(facts.getByRole('listitem')).toHaveCount(2);
  for (const [i, { name, size }] of files.slice(0, 2).entries()) {
    const item = facts.getByRole('listitem').nth(i);
    await expect(item).toContainText(name);
    const megabytes = size / 1e6;
    await expect(item).toContainText(
      `${megabytes < 9.95 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`,
    );
    await expect(item).toContainText('已備份');
    await expect(item).toContainText('4080');
  }

  // The buttons: below the photo on a phone, at the right edge on a computer.
  const actions = await one(page).getByRole('group', { name: '這張照片' }).boundingBox();
  const stage = await one(page).locator('[data-current]').boundingBox();
  const size = page.viewportSize();
  if (!actions || !stage || !size) throw new Error('nothing there');
  if (hasTouch) {
    expect(actions.y + actions.height).toBe(size.height);
    expect(actions.y).toBeGreaterThanOrEqual(stage.y + stage.height);
    for (const name of ['資訊', '原檔', '收起面板']) {
      const box = await button(page, name).boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0), name).toBeGreaterThanOrEqual(44);
    }
  } else {
    expect(actions.x + actions.width).toBe(size.width);
    expect(actions.x).toBeGreaterThan(stage.x + stage.width);
    expect(actions.height).toBeGreaterThan(actions.width);
  }

  // It follows the photo. One that waits says so.
  await page.goto(`./#photo=${photos[0]?.id}`);
  await button(page, '資訊').click();
  await expect(facts.getByRole('listitem').first()).toContainText('還沒備份');
  await page.keyboard.press('ArrowRight');
  await expect(facts).toBeVisible();
  const { name } = withDatabase((database) =>
    database
      .prepare('SELECT name FROM files WHERE photo_id = ? ORDER BY name')
      .get(photos[1]?.id ?? ''),
  ) as { name: string };
  await expect(facts.getByRole('listitem').first()).toContainText(name);
});

const EVENING = '2026:12:24 18:30:05';

async function importFiles(page: Page, files: Record<string, Buffer>) {
  await page
    .getByLabel('要匯入的檔案')
    .first()
    .setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, buffer, mimeType: '' })));
  const confirm = page.getByRole('region', { name: '匯入' });
  await expect(confirm.getByRole('heading')).toHaveText(/^選了/);
  await confirm.getByRole('button', { name: /^匯入/ }).click();
}
async function openEmpty(page: Page) {
  await logIn(page);
  await page.goto('./');
  await page.waitForFunction(() => window.__library?.getState().imports.uploading);
}
const waitUntilSafe = (page: Page) =>
  page.waitForFunction(() => {
    const { local, imports, photos } = window.__library.getState();
    return photos && !imports.copying?.running && !imports.uploading?.busy && local === 0;
  });

/** Presses it, and returns the name and the content that arrive. */
async function download(page: Page, press: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent('download'), press()]);
  return { name: file.suggestedFilename(), hash: sha256(readFileSync(await file.path())) };
}

test(
  'originals come back as they were, and with two files someone chooses',
  { tag: '@once' },
  async ({ page }) => {
    await openEmpty(page);
    const exif = { capturedAt: EVENING };
    const files = {
      'PXL_1.RAW-01.COVER.jpg': await drawJpeg(page, { exif }),
      'PXL_1.RAW-02.ORIGINAL.dng': makeDng({ ...exif, fraction: '7' }),
      'IMG (2).jpg': await drawJpeg(page, {
        left: '#3c3',
        exif: { capturedAt: '2026:12:24 19:00:00' },
      }),
    };
    await importFiles(page, files);
    await waitUntilSafe(page);
    await page.locator('main [data-photo]').last().click();
    await button(page, '原檔').click();
    const originals = panel(page, '原檔');
    await expect(originals.getByRole('button')).toHaveCount(2);
    for (const [format, name] of [
      ['JPG', 'PXL_1.RAW-01.COVER.jpg'],
      ['DNG', 'PXL_1.RAW-02.ORIGINAL.dng'],
    ] as const) {
      const file = await download(page, () =>
        originals.getByRole('button', { name: format }).click(),
      );
      expect(file).toEqual({ name, hash: sha256(files[name]) });
      await expect(page.getByText(`開始下載 ${name}`)).toBeVisible();
    }
    await button(page, '收起面板').click();
    await page.keyboard.press('ArrowLeft');
    await expect(picture(page)).toHaveAccessibleName(/19:00/);
    await hasPreviewAtAll(page);
    // Nothing to choose, and it starts at once.
    const single = await download(page, () => button(page, '原檔').click());
    expect(single).toEqual({ name: 'IMG (2).jpg', hash: sha256(files['IMG (2).jpg']) });
    await expect(originals).toHaveCount(0);

    // With an expired login, the page stays and asks for it first.
    await page.route('**/api/login', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { state: 'login' } })
        : route.continue(),
    );
    expireSessions();
    const later = await download(page, async () => {
      await button(page, '原檔').click();
      const dialog = page.getByRole('dialog', { name: '登入已經過期' });
      await expect(dialog).toBeVisible();
      // Keys do not reach the photo behind it.
      await page.keyboard.press('Escape');
      await dialog.getByRole('button', { name: '用 passkey 登入' }).click();
    });
    expect(later.hash).toBe(sha256(files['IMG (2).jpg']));
    await expect(picture(page)).toBeVisible();
  },
);

const hasPreviewAtAll = (page: Page) =>
  expect(picture(page).locator('[data-preview] img')).toBeAttached();

test('an original that is not in the cloud says so', { tag: '@once' }, async ({ page }) => {
  const photos = await open(page, 60);
  await tile(page, photos[0]?.id).click();
  await hasPreview(page, photos[0]?.id);
  await button(page, '原檔').click();
  const file = panel(page, '原檔').getByRole('button').first();
  await expect(file).toBeDisabled();
  await expect(file).toContainText('還沒備份，備份好才能下載');
});

test('a download that cannot start says why', { tag: '@once' }, async ({ page, context }) => {
  const photos = await open(page, 60);
  const single = withDatabase((database) =>
    database
      .prepare(
        `SELECT photo_id FROM files WHERE stored_at IS NOT NULL
         GROUP BY photo_id HAVING count(*) = 1 ORDER BY captured_at DESC`,
      )
      .get(),
  ) as { photo_id: string };
  expect(photos.length).toBe(60);
  await page.goto(`./#photo=${single.photo_id}`);
  await hasPreviewAtAll(page);
  await context.setOffline(true);
  await button(page, '原檔').click();
  await expect(panel(page, '原檔').getByRole('alert')).toContainText('連不到伺服器');
  await context.setOffline(false);
});

test('going back closes the panel first and then the photo', async ({ page }) => {
  const photos = await open(page, 400);
  await page.locator('main').evaluate((main) => (main.scrollTop = 900));
  await nextFrame(page);
  const index = await page.locator('main').evaluate((main) => {
    const { top } = main.getBoundingClientRect();
    const tiles = [...main.querySelectorAll<HTMLElement>('[data-photo]')];
    return tiles.findIndex((tile) => tile.getBoundingClientRect().top - top > 100);
  });
  const id = (await page.locator('main [data-photo]').nth(index).getAttribute('data-photo')) ?? '';
  const place = () => page.locator('main').evaluate((main) => main.scrollTop);
  const scrolled = await place();
  const entries = await page.evaluate(() => history.length);
  const facts = panel(page, '資訊');
  const close: [string, () => Promise<unknown>][] = [
    ['the back button of the browser or the phone', () => page.goBack()],
    ['Escape', () => page.keyboard.press('Escape')],
    ['the arrow', () => one(page).locator('header button').click()],
  ];
  for (const [name, goBack] of close) {
    await test.step(name, async () => {
      await tile(page, id).click();
      await expect(button(page, '回到圖庫')).toBeFocused();
      await button(page, '資訊').click();
      await expect(facts).toBeVisible();
      await goBack();
      await expect(facts).toBeHidden();
      await expect(picture(page)).toBeVisible();
      await expect(button(page, '資訊')).toHaveAttribute('aria-expanded', 'false');
      await goBack();
      await expect(one(page)).toBeHidden();
      await expect(tile(page, id)).toBeFocused();
      expect(await place()).toBe(scrolled);
      expect(page.url()).not.toContain('#');
    });
  }
  // The history does not grow with every look at a photo.
  expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(entries + 2);

  // The browser can go forward again too.
  await page.goForward();
  await expect(picture(page)).toBeVisible();
  await page.goForward();
  await expect(facts).toBeVisible();

  // Going back does not return to a photo from before.
  const current = photos.findIndex((photo) => photo.id === id);
  await page.keyboard.press('ArrowRight');
  await page.goBack();
  await expect(facts).toBeHidden();
  await hasPreview(page, photos[current + 1]?.id);
  await expect.poll(() => page.url()).toContain(photos[current + 1]?.id);

  // A reload changes nothing of all that.
  await button(page, '資訊').click();
  await page.reload();
  await expect(facts).toBeVisible();
  await hasPreview(page, photos[current + 1]?.id);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(facts).toBeHidden();
  if (await one(page).isVisible()) await page.keyboard.press('Escape');
  await expect(tile(page, photos[current + 1]?.id)).toBeFocused();
  await expect(tile(page, photos[current + 1]?.id)).toBeInViewport({ ratio: 1 });
});

test(
  'pressing the same button closes its panel, and the other one replaces it',
  { tag: '@parked' },
  async ({ page }) => {
    const photos = await open(page, 60);
    await page.goto(`./#photo=${photos[1]?.id}`);
    await hasPreview(page, photos[1]?.id);
    await button(page, '資訊').click();
    await button(page, '原檔').click();
    await expect(panel(page, '原檔')).toBeVisible();
    await expect(panel(page, '資訊')).toBeHidden();
    await button(page, '原檔').click();
    await expect(panel(page, '原檔')).toBeHidden();
    await expect(picture(page)).toBeVisible();
    // This page was opened with a photo, so the grid takes its place.
    await button(page, '回到圖庫').click();
    await expect(tile(page, photos[1]?.id)).toBeFocused();
    expect(page.url()).not.toContain('#');
  },
);

test(
  'an address of a photo that the list does not have yet',
  { tag: '@once' },
  async ({ page }) => {
    const { photos: made } = await fillCloud({ photos: 4000 });
    const photos = made.toReversed();
    await logIn(page);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/photos?before=*', async (route) => {
      await held;
      await route.continue();
    });
    const id = photos[3000]?.id;
    await page.goto(`./#photo=${id}`);
    await hasPreview(page, id);
    expect((await state(page)).photos).toBe(500);
    await expect(one(page).getByRole('heading', { level: 1 })).toHaveText(/年.*週/);
    const before = await boxOf(page);
    release();
    await waitUntilRefreshed(page);
    await hasPreview(page, id);
    expect(await boxOf(page)).toEqual(before);
    // Now it has neighbours.
    await page.keyboard.press('ArrowRight');
    await hasPreview(page, photos[3001]?.id);
    await page.keyboard.press('Escape');
    await expect(tile(page, photos[3001]?.id)).toBeFocused();
    await expect(tile(page, photos[3001]?.id)).toBeInViewport({ ratio: 1 });
  },
);

test(
  'an address of a photo that does not exist leads to the library',
  { tag: '@once' },
  async ({ page }) => {
    await open(page, 20);
    await page.goto('./#photo=99999999-0000-4000-8000-000000000001');
    await expect(page.getByText('這張照片已經不在圖庫')).toBeVisible();
    await expect(one(page)).toBeHidden();
    expect(page.url()).not.toContain('#');
    await page.goto('./#photo=../../etc');
    await waitUntilRefreshed(page);
    await expect(one(page)).toBeHidden();
  },
);

test(
  'new and deleted photos do not change which one is open',
  { tag: '@once' },
  async ({ page }) => {
    const photos = await open(page, 30);
    await tile(page, photos[2]?.id).click();
    await button(page, '資訊').click();
    await hasPreview(page, photos[2]?.id);
    let change = 100;
    const remove = (id: string | undefined) =>
      withDatabase((database) => {
        change++;
        database.prepare('DELETE FROM files WHERE photo_id = ?').run(id ?? '');
        database
          .prepare('UPDATE photos SET deleted = 1, change = ? WHERE id = ?')
          .run(change, id ?? '');
        database.prepare('UPDATE library SET last_change = ?').run(change);
      });
    const comeBack = async () => {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await waitUntilRefreshed(page);
    };
    // Everything before it is gone, so it is the first one now.
    remove(photos[0]?.id);
    remove(photos[1]?.id);
    await comeBack();
    await hasPreview(page, photos[2]?.id);
    await page.keyboard.press('ArrowLeft');
    await hasPreview(page, photos[2]?.id);
    await page.keyboard.press('ArrowRight');
    await hasPreview(page, photos[3]?.id);
    // And then the open one, with its panel.
    remove(photos[3]?.id);
    await comeBack();
    await expect(page.getByText('這張照片已經不在圖庫')).toBeVisible();
    await expect(one(page)).toBeHidden();
    await expect(tile(page, photos[4]?.id)).toBeFocused();
    expect(page.url()).not.toContain('#');
  },
);

test(
  'without the preview it says so, and tries again',
  { tag: '@once' },
  async ({ page, context }) => {
    const photos = await open(page, 600);
    const failing = '**/preview/*';
    await page.route(failing, (route) => route.fulfill({ status: 503, json: {} }));
    await tile(page, photos[2]?.id).click();
    const status = one(page).getByRole('status');
    await expect(status).toContainText('現在看到的是縮圖。雲端檔案空間沒有回應');
    await expect(picture(page).locator('img')).toHaveCount(1);
    await page.unroute(failing);
    await button(page, '再試一次').click();
    await hasPreview(page, photos[2]?.id);
    await expect(status).toBeEmpty();

    // When the network is back, nobody has to press anything.
    await waitForPreviews(page, 3);
    await context.setOffline(true);
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    await expect(status).toContainText('連不到伺服器');
    // A photo without even a thumbnail does not claim to show one.
    await page.goto(`./#photo=${photos.at(-1)?.id}`);
    await expect(status).toHaveText('連不到伺服器再試一次');
    await expect(picture(page)).toHaveCount(0);
    await page.keyboard.press('ArrowLeft');
    await expect(status).toHaveText('連不到伺服器再試一次');
    await expect(picture(page)).toHaveCount(0);
    await context.setOffline(false);
    await hasPreview(page, photos.at(-2)?.id);

    // Another device has not made it yet.
    withDatabase((database) =>
      database.prepare('UPDATE photos SET preview = NULL WHERE id = ?').run(photos[20]?.id ?? ''),
    );
    await page.goto(`./#photo=${photos[20]?.id}`);
    await expect(status).toContainText('現在看到的是縮圖。預覽圖還沒上傳');

    // And a file that cannot be drawn at all.
    withDatabase((database) =>
      database
        .prepare(
          `UPDATE photos SET preview = NULL, thumbnail = NULL, ratio = NULL, displayable = 0,
                name = 'IMG_9.HEIC', change = 1000 WHERE id = ?`,
        )
        .run(photos[21]?.id ?? ''),
    );
    withDatabase((database) => database.exec('UPDATE library SET last_change = 1000'));
    await page.reload();
    await waitUntilRefreshed(page);
    await page.keyboard.press('ArrowRight');
    await expect(one(page).getByText('IMG_9.HEIC')).toBeVisible();
    await expect(one(page).getByText('不能顯示這種檔案')).toBeVisible();
    await expect(status).toBeEmpty();
  },
);

test(
  'a photo that is still uploading is shown from this device',
  { tag: '@parked' },
  async ({ page }) => {
    await openEmpty(page);
    // Nothing reaches the cloud, not even the names.
    await page.route('**/api/files', (route) => route.abort());
    const exif = { capturedAt: EVENING, make: 'Anthotype', model: 'Test 1' };
    await importFiles(page, {
      'IMG_1.jpg': await drawJpeg(page, { width: 1200, height: 800, exif }),
    });
    const waiting = page.locator('main [data-photo]').first();
    await expect(waiting.locator('img')).toHaveAttribute('src', /^blob:/);
    const id = await waiting.getAttribute('data-photo');
    await waiting.click();
    await hasPreviewAtAll(page);
    const image = picture(page).locator('[data-preview] img');
    expect(await image.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1200);
    await expect(one(page).getByRole('status')).toBeEmpty();
    await button(page, '資訊').click();
    const facts = panel(page, '資訊');
    await expect(facts).toContainText('Anthotype Test 1');
    await expect(facts.getByRole('listitem')).toContainText('IMG_1.jpg');
    await expect(facts.getByRole('listitem')).toContainText('還沒備份');
    // The browser has read it after a reload as well.
    await page.reload();
    await expect(facts.getByRole('listitem')).toContainText('IMG_1.jpg');
    await hasPreviewAtAll(page);
    expect(page.url()).toContain(id);
    const before = await boxOf(page);

    // While it is open, it arrives in the cloud. It stays on the screen.
    const seen = page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          let wasAlwaysThere = true;
          const check = () => {
            const image = document.querySelector<HTMLImageElement>(
              '[data-current] [data-preview] img',
            );
            if (!image?.naturalWidth) wasAlwaysThere = false;
            if (window.__library.getState().local === 0) resolve(wasAlwaysThere);
            else requestAnimationFrame(check);
          };
          check();
        }),
    );
    await page.unroute('**/api/files');
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await waitUntilSafe(page);
    expect(await seen).toBe(true);
    await expect(facts.getByRole('listitem')).toContainText('已備份');
    await expect(picture(page)).toBeVisible();
    expect(await boxOf(page)).toEqual(before);
  },
);

test(
  'a photo that gets another id in the cloud stays open',
  { tag: '@parked' },
  async ({ page }) => {
    await openEmpty(page);
    const jpeg = await drawJpeg(page, { exif: { capturedAt: EVENING } });
    await importFiles(page, { 'PXL_1.jpg': jpeg });
    await waitUntilSafe(page);
    const known = await page.locator('main [data-photo]').getAttribute('data-photo');
    // The RAW of the same photo comes later, and nobody has told this device yet.
    await page.route(/\/api\/files(\/check)?$/, (route) => route.abort());
    await importFiles(page, { 'PXL_1.dng': makeDng({ capturedAt: EVENING, fraction: '3' }) });
    await expect(page.locator('main [data-photo]')).toHaveCount(2);
    const local = page.locator(`main [data-photo]:not([data-photo="${known}"])`);
    await expect(local.locator('img')).toHaveAttribute('src', /^blob:/);
    await local.click();
    await hasPreviewAtAll(page);
    await page.unroute(/\/api\/files(\/check)?$/);
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await expect.poll(() => page.url()).toContain(known);
    await expect(picture(page)).toBeVisible();
    await button(page, '資訊').click();
    await expect(panel(page, '資訊').getByRole('listitem')).toHaveCount(2);
  },
);

test(
  'a photo of this device stays open, however long it takes to find it',
  { tag: '@parked' },
  async ({ page }) => {
    await openEmpty(page);
    await page.route('**/api/files', (route) => route.abort());
    // A scan does not say when it was taken.
    await importFiles(page, { 'scan.jpg': await drawJpeg(page) });
    const waiting = page.locator('main [data-photo]').first();
    await expect(waiting.locator('img')).toHaveAttribute('src', /^blob:/);
    const id = await waiting.getAttribute('data-photo');
    await waiting.click();
    await button(page, '資訊').click();
    const facts = panel(page, '資訊');
    await expect(facts.getByRole('term')).toHaveText(['檔案時間']);

    await page.route('**/importer*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 7000));
      await route.continue();
    });
    await page.reload();
    await expect(facts.getByRole('listitem')).toContainText('scan.jpg', { timeout: 15_000 });
    await hasPreviewAtAll(page);
    expect(page.url()).toContain(id);
  },
);

test(
  'an open photo gets the preview that another device sends',
  { tag: '@parked' },
  async ({ page, context }) => {
    const photos = await open(page, 20);
    const id = photos[0]?.id ?? '';
    withDatabase((database) =>
      database.prepare('UPDATE photos SET preview = NULL WHERE id = ?').run(id),
    );
    await tile(page, id).click();
    await expect(one(page).getByRole('status')).toContainText('預覽圖還沒上傳');
    const other = await context.newPage();
    await other.goto('./');
    const image = await drawJpeg(other);
    const status = await other.evaluate(
      async ({ path, bytes }) => {
        const headers = { 'content-type': 'image/jpeg' };
        const body = new Uint8Array(bytes);
        return (await fetch(path, { method: 'PUT', headers, body })).status;
      },
      { path: `/api/photos/${id}/preview?hash=${sha256(image)}`, bytes: [...image] },
    );
    expect(status).toBe(200);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await hasPreview(page, id);
    await expect(one(page).getByRole('status')).toBeEmpty();
  },
);

test('looking at photos loads no engine or decoder', { tag: '@once' }, async ({ page }) => {
  const files: string[] = [];
  page.on('request', (request) => files.push(request.url()));
  const photos = await open(page, 20);
  await tile(page, photos[1]?.id).click();
  await waitForPreviews(page, 3);
  await button(page, '資訊').click();
  expect(files.filter((url) => /wasm|decoder|engine/.test(url))).toEqual([]);
});
