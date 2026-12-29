// One photo in large: opening, switching, zooming, the panels and the way back.
import { readFileSync } from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';
import { expireSessions, fillCloud, logIn, test, withDatabase } from '../../cloud.ts';
import { expect } from '../../fixtures.ts';
import { drawJpeg, importFiles, makeDng, openEmpty, sha256, waitUntilSafe } from '../../photos.ts';

const one = (page: Page) => page.getByRole('region', { name: '照片' });
/** About the photo. The one after it is about versions. */
const statusOf = (page: Page) => one(page).getByRole('status').first();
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
  await page.goto('./#all');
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

const markButton = (page: Page, name: string) =>
  one(page).getByRole('group', { name: '標記' }).getByRole('button', { name, exact: true });
/** Pressed ones. */
const marksOf = (page: Page) =>
  one(page).getByRole('group', { name: '標記' }).getByRole('button', { pressed: true });

/** How many photos have marks that are only on this device. */
const storedMarks = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('anthotype-outbox');
        open.onerror = () => reject(open.error ?? new Error('no database'));
        open.onsuccess = () => {
          const count = open.result.transaction('photos').objectStore('photos').count();
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
        };
      }),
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
  async #send(type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: Point[]) {
    const touchPoints = points.map((point, id) => ({ ...point, id }));
    await this.#session.send('Input.dispatchTouchEvent', { type, touchPoints });
  }
  /** The browser or the system has taken over. */
  cancel = () => this.#send('touchCancel', []);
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
  const files: string[] = [];
  page.on('request', (request) => files.push(request.url()));
  const photos = await open(page, 60);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let isFailing = true;
  await page.route('**/preview/*', async (route) => {
    await held;
    await (isFailing ? route.fulfill({ status: 503, json: {} }) : route.continue());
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
  await expect(statusOf(page)).toHaveText('載入中…');

  release();
  await expect(statusOf(page)).toContainText('現在看到的是縮圖。雲端檔案空間沒有回應');
  isFailing = false;
  await button(page, '再試一次').click();
  await hasPreview(page, photo?.id);
  expect(await boxOf(page)).toEqual(before);
  await expect(statusOf(page)).toBeEmpty();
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
  expect(files.filter((url) => /wasm|decoder|engine/.test(url))).toEqual([]);
});

test(
  'a finger pulls the next photo onto the screen, chooses a flag, or selects photos',
  { tag: '@phone' },
  async ({ page }) => {
    const photos = await open(page, 40);
    await tile(page, photos[1]?.id).click();
    await waitForPreviews(page, 3);
    // The buttons are only for a mouse.
    await expect(button(page, '下一張')).toBeHidden();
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

    // Up and down moves nothing. It goes through the flags.
    const middle = { x: 200, y: 400 };
    const chosen = one(page).locator('[data-chosen]');
    const before = await boxOf(page);
    await fingers.drag(middle, 0, 60);
    await expect(chosen).toHaveText('淘汰');
    expect(await boxOf(page)).toEqual(before);
    await fingers.cancel();
    await expect(chosen).toBeHidden();
    await expect(marksOf(page)).toHaveCount(0);
    await fingers.drag(middle, 0, -60);
    await expect(chosen).toHaveText('保留');
    await fingers.up();
    await expect(chosen).toBeHidden();
    await expect(marksOf(page)).toHaveAccessibleName('保留');
    // Not `tap`: right after a quick finger, Chrome takes it for the end of a fling.
    await button(page, '復原').click();
    await expect(marksOf(page)).toHaveCount(0);
    for (const target of await one(page)
      .getByRole('group', { name: '標記' })
      .getByRole('button')
      .all()) {
      const box = await target.boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }

    // In the library, holding one selects it, but not while the finger scrolls.
    await page.goBack();
    await expect(one(page)).toBeHidden();
    const centerOf = async (index: number) => {
      const box = await tile(page, photos[index]?.id).boundingBox();
      return {
        x: (box?.x ?? 0) + (box?.width ?? 0) / 2,
        y: (box?.y ?? 0) + (box?.height ?? 0) / 2,
      };
    };
    const title = page.locator('header h1');
    await fingers.drag(await centerOf(9), 0, -60);
    // Longer than a finger has to hold.
    await page.waitForTimeout(700);
    await fingers.up();
    await expect(title).toContainText('全部照片');
    await fingers.down(await centerOf(9));
    await expect(title).toHaveText('選了 1 張');
    await fingers.up();
    // The end of it is not a press.
    await expect(tile(page, photos[9]?.id)).toHaveAttribute('aria-pressed', 'true');
    await tile(page, photos[8]?.id).click();
    await expect(title).toHaveText('選了 2 張');
    await page.goBack();
    await expect(title).toContainText('全部照片');
    await expect(tile(page, photos[8]?.id)).toBeVisible();
  },
);

test('keys and buttons switch, up to both ends, and mark one or many, and a filter shows some', async ({
  page,
}) => {
  const photos = await open(page, 5);
  await tile(page, photos[3]?.id).click();
  await page.keyboard.press('ArrowRight');
  await hasPreview(page, photos[4]?.id);
  await page.keyboard.press('ArrowRight');
  await expect(picture(page)).toHaveAccessibleName(/週/);
  await hasPreview(page, photos[4]?.id);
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

  // Marks are on the screen and on this device, before the cloud has heard of them.
  let isAway = true;
  await page.route('**/api/photos', (route) =>
    isAway && route.request().method() === 'PATCH' ? route.abort() : route.continue(),
  );
  await page.keyboard.press('p');
  await page.keyboard.press('3');
  await markButton(page, '4 顆星').click();
  await page.keyboard.press('Control+z');
  await expect(markButton(page, '3 顆星')).toHaveAttribute('aria-pressed', 'true');
  await expect(markButton(page, '保留')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  const marked = tile(page, photos[0]?.id);
  await expect(marked).toHaveAccessibleName(/保留，3 顆星/);
  // Long enough to be written, and to fail in the cloud.
  await expect.poll(() => storedMarks(page)).toBe(1);
  await page.reload();
  await waitUntilRefreshed(page);
  await expect(marked).toHaveAccessibleName(/保留，3 顆星/);
  isAway = false;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  // The list on this device has them now.
  await expect.poll(() => storedMarks(page)).toBe(0);
  await expect(marked).toHaveAccessibleName(/保留，3 顆星/);
  const inCloud = withDatabase((database) =>
    database.prepare('SELECT flag, stars FROM photos WHERE id = ?').get(photos[0]?.id ?? ''),
  );
  expect({ ...inCloud }).toEqual({ flag: 1, stars: 3 });

  // The list on this device is enough for a filter.
  await page.context().setOffline(true);
  const filter = async (...choices: (string | RegExp)[]) => {
    await page.getByRole('button', { name: '過濾', exact: true }).click();
    const choicesOf = page.getByRole('dialog', { name: '過濾' });
    for (const name of choices) await choicesOf.getByRole('button', { name }).click();
    await page.keyboard.press('Escape');
    await expect(choicesOf).toBeHidden();
  };
  const tiles = page.locator('main [data-photo]');
  await filter(/^保留/, '3 顆星以上');
  await expect(page.getByText('保留，3 顆星以上 1 張')).toBeVisible();
  await expect(tiles).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 2 })).toHaveCount(1);
  await marked.click();
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  await filter(/^保留/, /^無標記/, '不限');
  await expect(tiles).toHaveCount(4);
  await tile(page, photos[2]?.id).click();
  await page.keyboard.press('p');
  await expect(markButton(page, '保留')).toHaveAttribute('aria-pressed', 'true');
  await expect(one(page).getByText('2 / 4')).toBeVisible();
  // It stays until someone goes back. Then the next one has the focus.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(one(page).getByText('2 / 4')).toBeVisible();
  await page.goBack();
  await expect(tiles).toHaveCount(3);
  await expect(tile(page, photos[3]?.id)).toBeFocused();

  await filter(/^無標記/, /^淘汰/);
  await expect(tiles).toHaveCount(0);
  await page.getByRole('region', { name: '沒有照片' }).getByRole('button').click();
  await expect(tiles).toHaveCount(5);
  await expect(page.getByRole('button', { name: '過濾', exact: true })).toBeFocused();

  // What was open before a selection does not open again after it.
  const menu = page.getByRole('dialog', { name: '選單' });
  await page.getByRole('button', { name: '選單' }).click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // The circle appears below the mouse, and Shift adds everything up to another one.
  const title = page.locator('header h1');
  const flags = async () => {
    const names = await tiles.evaluateAll((all) => all.map((tile) => tile.ariaLabel ?? ''));
    return names.map((name) => /保留|淘汰/.exec(name)?.[0] ?? '');
  };
  expect(await flags()).toEqual(['保留', '', '保留', '', '']);
  await tile(page, photos[1]?.id).hover();
  await tile(page, photos[1]?.id).click({ position: { x: 16, y: 16 } });
  await tile(page, photos[3]?.id).click({ modifiers: ['Shift'] });
  await expect(title).toHaveText('選了 3 張');
  await page.keyboard.press('x');
  await expect(title).toContainText('全部照片');
  expect(await flags()).toEqual(['保留', '淘汰', '淘汰', '淘汰', '']);
  await expect(menu).toBeHidden();
  await page.getByRole('button', { name: '復原' }).click();
  expect(await flags()).toEqual(['保留', '', '保留', '', '']);

  // All that match, and they leave the filter together.
  await filter(/^無標記/);
  await expect(tiles).toHaveCount(3);
  await page.getByRole('button', { name: '選取', exact: true }).click();
  await page.getByRole('button', { name: '全選' }).click();
  await expect(title).toHaveText('選了 3 張');
  await page.getByRole('button', { name: '星等' }).click();
  // Escape only closes the choices first.
  await expect(page.getByRole('dialog', { name: '星等' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '星等' })).toBeHidden();
  await expect(title).toHaveText('選了 3 張');
  await page.getByRole('button', { name: '全部不選' }).click();
  await page.getByRole('button', { name: '全選' }).click();
  await expect(title).toHaveText('選了 3 張');
  await expect(page.getByRole('dialog', { name: '星等' })).toBeHidden();
  await page.getByRole('button', { name: '淘汰' }).click();
  await expect(tiles).toHaveCount(0);
  await page.getByRole('button', { name: '復原' }).click();
  await expect(tiles).toHaveCount(3);

  // Still without a network: a deleted photo makes room for the next one.
  await tile(page, photos[1]?.id).click();
  await page.keyboard.press('Delete');
  await expect(one(page).getByText('1 / 2')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(one(page).getByText('1 / 3')).toBeVisible();
  await button(page, '刪除').click();
  await expect(one(page).getByText('1 / 2')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tiles).toHaveCount(2);
  const openTrash = async () => {
    await page.getByRole('button', { name: '選單' }).click();
    await menu.getByRole('button', { name: /^垃圾桶/ }).click();
  };
  await openTrash();
  await expect(title).toHaveText('垃圾桶1 張');
  await expect(page.getByRole('button', { name: '回到圖庫' })).toBeFocused();
  await expect(tile(page, photos[1]?.id)).toBeVisible();
  // The cloud has not heard of it yet.
  await expect(page.getByRole('heading', { name: '還有 30 天' })).toBeVisible();
  const empty = page.getByRole('button', { name: '清空' });
  await expect(empty).toHaveAttribute('aria-disabled', 'true');
  await empty.click({ force: true });
  await expect(page.getByText('沒有網路，不能永久刪除')).toBeVisible();
  await tile(page, photos[1]?.id).click();
  await expect(one(page).getByRole('group')).toHaveAccessibleName('這張照片');
  await expect(one(page).getByText('還有 30 天會永久刪除')).toBeVisible();
  await button(page, '救回').click();
  await expect(page.getByRole('heading', { name: '垃圾桶是空的' })).toBeVisible();
  await page.goBack();
  await expect(title).toContainText('全部照片');
  await expect(tiles).toHaveCount(3);

  // For good, with a network, and only after a question.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect(tiles).toHaveCount(0);
  await page.context().setOffline(false);
  await openTrash();
  await expect(title).toHaveText('垃圾桶3 張');
  // They are from more than one day, and have the same time left.
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['還有 30 天']);
  await page.getByRole('button', { name: '選取', exact: true }).click();
  await page.getByRole('button', { name: '選取 還有 30 天' }).click();
  await expect(title).toHaveText('選了 3 張');
  await page.keyboard.press('Escape');

  // The cloud begins to erase one of them before it hears that it should stay.
  await page.context().setOffline(true);
  await tile(page, photos[1]?.id).click();
  await button(page, '救回').click();
  await page.keyboard.press('Escape');
  await expect(title).toHaveText('垃圾桶2 張');
  withDatabase((database) => {
    database.exec('UPDATE library SET last_change = last_change + 1');
    database
      .prepare(
        'UPDATE photos SET erase_at = 1, change = (SELECT last_change FROM library) WHERE id = ?',
      )
      .run(photos[1]?.id ?? '');
  });
  await page.context().setOffline(false);
  const tooLate = page.getByText('1 張照片來不及救回，已經永久刪除');
  await expect(tooLate).toBeVisible();
  await page.getByRole('button', { name: '知道了' }).click();
  await expect(tooLate).toBeHidden();
  await expect(title).toHaveText('垃圾桶2 張');

  await expect(empty).not.toHaveAttribute('aria-disabled');
  await empty.click();
  const question = page.getByRole('alertdialog', { name: '永久刪除 2 張照片？' });
  await expect(question.getByRole('button', { name: '取消' })).toBeFocused();
  await question.getByRole('button', { name: '永久刪除' }).click();
  await expect(page.getByRole('heading', { name: '垃圾桶是空的' })).toBeVisible();
  await expect(page.getByText('已永久刪除 2 張')).toBeVisible();
  const left = () =>
    withDatabase(
      (database) =>
        database.prepare('SELECT COUNT(*) AS photos FROM photos WHERE deleted = 0').get()?.photos,
    );
  await expect.poll(left).toBe(2);
});

test(
  'a wheel, two fingers and a double tap zoom, and dragging has limits',
  { tag: '@both' },
  async ({ page, hasTouch }) => {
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
      // The same goes for up and down, which says nothing about the photo now.
      await fingers.drag({ x: 200, y: 300 }, 0, 150);
      await expect(one(page).locator('[data-chosen]')).toBeHidden();
      await fingers.up();
      await expect(marksOf(page)).toHaveCount(0);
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
  },
);

test(
  'the panel lists what is known about the photo and its files',
  { tag: '@both' },
  async ({ page, hasTouch }) => {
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
      // The smallest phone.
      await page.setViewportSize({ width: 360, height: 640 });
      for (const name of ['修圖', '資訊', '相簿', '原檔', '刪除', '收起面板']) {
        const box = await button(page, name).boundingBox();
        expect(Math.min(box?.width ?? 0, box?.height ?? 0), name).toBeGreaterThanOrEqual(44);
        expect((box?.x ?? 0) + (box?.width ?? 0), name).toBeLessThanOrEqual(360);
      }
    } else {
      expect(actions.x + actions.width).toBe(size.width);
      expect(actions.x).toBeGreaterThan(stage.x + stage.width);
      expect(actions.height).toBeGreaterThan(actions.width);
    }

    // The albums and the pictures of the two files leave room for each other.
    await button(page, '相簿').click();
    await expect(facts).toBeHidden();
    const albums = await panel(page, '相簿').boundingBox();
    const pictures = await one(page).getByRole('group', { name: '檔案' }).boundingBox();
    if (!albums || !pictures) throw new Error('nothing there');
    if (hasTouch) expect(pictures.y + pictures.height).toBeLessThanOrEqual(albums.y);
    else expect(pictures.x + pictures.width).toBeLessThanOrEqual(albums.x);
    await panel(page, '相簿').getByRole('button', { name: '放進新相簿' }).click({ trial: true });

    // It follows the photo. One that waits says so.
    await page.goto(`./#photo=${photos[0]?.id}`);
    await button(page, '資訊').click();
    await expect(facts.getByRole('listitem').first()).toContainText('還沒備份');
    await button(page, '原檔').click();
    const file = panel(page, '原檔').getByRole('button').first();
    await expect(file).toBeDisabled();
    await expect(file).toContainText('還沒備份，備份好才能下載');
    await button(page, '資訊').click();
    await page.keyboard.press('ArrowRight');
    await expect(facts).toBeVisible();
    const { name } = withDatabase((database) =>
      database
        .prepare('SELECT name FROM files WHERE photo_id = ? ORDER BY name')
        .get(photos[1]?.id ?? ''),
    ) as { name: string };
    await expect(facts.getByRole('listitem').first()).toContainText(name);
  },
);

const EVENING = '2026:12:24 18:30:05';

/** Presses it, and returns the name and the content that arrive. */
async function download(page: Page, press: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent('download'), press()]);
  return { name: file.suggestedFilename(), hash: sha256(readFileSync(await file.path())) };
}

test('originals come back as they were, and with two files someone chooses', async ({
  page,
  context,
}) => {
  await logIn(page);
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

  await context.setOffline(true);
  await button(page, '原檔').click();
  await expect(originals.getByRole('alert')).toContainText('連不到伺服器');
  await context.setOffline(false);
});

const hasPreviewAtAll = (page: Page) =>
  expect(picture(page).locator('[data-preview] img')).toBeAttached();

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
      expect(page.url()).toMatch(/#all$/);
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

test('an address of a photo that the list does not have yet, or that does not exist', async ({
  page,
}) => {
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

  await page.goto('./#photo=99999999-0000-4000-8000-000000000001');
  await expect(page.getByText('這張照片已經不在圖庫')).toBeVisible();
  await expect(one(page)).toBeHidden();
  expect(page.url()).toMatch(/#all$/);
  await page.goto('./#photo=../../etc');
  await waitUntilRefreshed(page);
  await expect(one(page)).toBeHidden();
});

test('new and deleted photos do not change which one is open', async ({ page }) => {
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
  expect(page.url()).toMatch(/#all$/);
});
