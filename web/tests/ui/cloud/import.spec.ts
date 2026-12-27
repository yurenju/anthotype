// The way of a photo from a card or a phone to the cloud. Only the network is
// made to fail; the Worker, the database and the files on the device are real.
import { readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { jpegWithExif, makeHeic, makeTiff } from '../../../../shared/testing/photo-files.ts';
import { expireSessions, fillCloud, logIn, losePart, test, withDatabase } from '../../cloud.ts';
import { expect, openMenu, samplePath } from '../../fixtures.ts';
import { drawJpeg, type Files, makeDng, sha256, writeFiles } from '../../photos.ts';

const EVENING = '2026:12:24 18:30:05';
const LATER = '2026:12:24 19:00:00';
const MB = 1024 * 1024;

const photos = (page: Page) => page.locator('main button[data-photo]');
const state = (page: Page) => page.evaluate(() => window.__library.getState());
const imports = async (page: Page) => (await state(page)).imports;
const confirm = (page: Page) => page.getByRole('region', { name: '匯入' });
const importNow = (page: Page) => confirm(page).getByRole('button', { name: /^匯入/ });

async function open(page: Page) {
  await page.goto('./');
  await page.waitForFunction(() => window.__library?.getState().imports.uploading);
}

/** Chooses files the way a user does, and waits until all have been looked at. */
async function choose(page: Page, info: TestInfo, files: Files) {
  const folder = writeFiles(info, files);
  await page
    .getByLabel('要匯入的檔案')
    .first()
    .setInputFiles(Object.keys(files).map((name) => path.join(folder, name)));
  await expect(confirm(page).getByRole('heading')).toHaveText(/^選了/);
}

const waitUntilSafe = (page: Page) =>
  page.waitForFunction(() => {
    const { local, imports } = window.__library.getState();
    const { uploading, copying } = imports;
    return (
      !copying?.running && uploading && uploading.photosDone === uploading.photos && local === 0
    );
  });
const waitUntilCopied = (page: Page) =>
  page.waitForFunction(() => window.__library.getState().imports.copying?.running === false);

/** The names of all files that wait on the device. */
const copies = (page: Page) =>
  page.evaluate(async () => {
    const names: string[] = [];
    const folder = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('originals', { create: true });
    for await (const name of folder.keys()) names.push(name);
    return names;
  });

interface Row {
  hash: string;
  name: string;
  photo_id: string;
  stored: number;
}
const stored = () =>
  withDatabase((database) =>
    database
      .prepare(
        'SELECT hash, name, photo_id, stored_at IS NOT NULL AS stored FROM files ORDER BY name',
      )
      .all(),
  ) as unknown as Row[];

/** What the browser gets when it downloads the original. */
const download = (page: Page, hash: string) =>
  page.evaluate(async (hash) => {
    const response = await fetch(`/api/files/${hash}`);
    const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }, hash);

/** The Worker of the tests always has a setup code, and would ask for it. */
const asAfterSetup = (page: Page) =>
  page.route('**/api/login', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { state: 'login' } })
      : route.continue(),
  );

const failure = (code: string, status = 500) => ({
  status,
  json: { error: { code, stage: 'test', message: '' } },
});

test('a JPEG and a RAW become one photo, and both come back as they were', async ({
  page,
}, info) => {
  await logIn(page);
  await open(page);
  const exif = { capturedAt: EVENING, orientation: 6, make: 'Anthotype', model: 'Test 1' };
  const files = {
    'PXL_1.RAW-01.COVER.jpg': await drawJpeg(page, { exif }),
    'PXL_1.RAW-02.ORIGINAL.dng': makeDng({ capturedAt: EVENING, fraction: '7' }),
    'PXL_2.mp4': Buffer.from('a video'),
    'notes.txt': Buffer.from('text'),
  };
  await choose(page, info, files);
  await expect(confirm(page).getByRole('heading')).toHaveText('選了 1 張');
  await expect(confirm(page)).toContainText('略過 1 個影片');
  await expect(confirm(page)).toContainText('略過 1 個不是照片的檔案（.txt）');
  await expect(confirm(page).getByRole('button', { name: /PXL_1/ })).toContainText('JPG + RAW');
  await importNow(page).click();
  await waitUntilSafe(page);

  await expect(photos(page)).toHaveCount(1);
  await expect(photos(page)).toHaveAccessibleName('2026 年 12 月 24 日 週四 18:30');
  const rows = stored();
  expect(rows.map(({ name, stored }) => [name, stored])).toEqual([
    ['PXL_1.RAW-01.COVER.jpg', 1],
    ['PXL_1.RAW-02.ORIGINAL.dng', 1],
  ]);
  expect(new Set(rows.map(({ photo_id }) => photo_id)).size).toBe(1);
  for (const { name, hash } of rows) {
    expect(hash).toBe(sha256(files[name as keyof typeof files]));
    expect(await download(page, hash)).toBe(hash);
  }
  // The device keeps nothing that is safe.
  expect(await copies(page)).toEqual([]);
  await page.getByRole('button', { name: '已備份' }).click();
  await expect(page.getByText('所有照片都備份好了')).toBeVisible();
});

/** How the server shows a photo: sizes, and the colors at these places (0 to 1). */
async function look(page: Page, kind: 'thumbnail' | 'preview', places: [number, number][]) {
  const id = await photos(page).first().getAttribute('data-photo');
  return page.evaluate(
    async ({ id, kind, places }) => {
      const photo = await (await fetch(`/api/photos/${id}`)).json();
      const response = await fetch(`/api/photos/${id}/${kind}/${photo[kind]}`);
      const image = await createImageBitmap(await response.blob());
      const { width, height } = image;
      const context = new OffscreenCanvas(width, height).getContext('2d');
      context?.drawImage(image, 0, 0);
      const colors = places.map(([x, y]) => [
        ...(context?.getImageData(x * width, y * height, 1, 1).data.slice(0, 3) ?? []),
      ]);
      return { type: response.headers.get('content-type'), width, height, colors };
    },
    { id, kind, places },
  );
}
/** The compression of the pictures changes colors a little, but never this much. */
const expectColor = (actual: number[] | undefined, expected: number[], tolerance = 12) => {
  for (const [index, value] of expected.entries()) {
    expect(
      Math.abs((actual?.[index] ?? -999) - value),
      `${actual?.join()} is not ${expected.join()}`,
    ).toBeLessThan(tolerance);
  }
};

test(
  'a JPEG gets a thumbnail and a preview that stand upright',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    // 6: what is stored on the left is shown at the top.
    const exif = { capturedAt: EVENING, orientation: 6 };
    await choose(page, info, {
      'a.jpg': await drawJpeg(page, { width: 3000, height: 2000, exif }),
    });
    await importNow(page).click();
    await waitUntilSafe(page);
    const places: [number, number][] = [
      [0.5, 0.2],
      [0.5, 0.8],
    ];
    const thumbnail = await look(page, 'thumbnail', places);
    expect(thumbnail).toMatchObject({ type: 'image/webp', width: 267, height: 400 });
    const preview = await look(page, 'preview', places);
    expect(preview).toMatchObject({ type: 'image/webp', width: 1707, height: 2560 });
    for (const { colors } of [thumbnail, preview]) {
      expectColor(colors[0], [0xcc, 0x33, 0x33]);
      expectColor(colors[1], [0x33, 0x66, 0xcc]);
    }
  },
);

test(
  'a TIFF does too, although browsers cannot read it',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await choose(page, info, {
      'scan.tif': Buffer.from(makeTiff(900, 600, { capturedAt: EVENING, orientation: 8 })),
    });
    await importNow(page).click();
    await waitUntilSafe(page);
    // 8: what is stored on the left is shown at the bottom.
    const thumbnail = await look(page, 'thumbnail', [
      [0.5, 0.2],
      [0.5, 0.8],
    ]);
    expect(thumbnail).toMatchObject({ width: 267, height: 400 });
    expectColor(thumbnail.colors[0], [0, 255, 0]);
    expectColor(thumbnail.colors[1], [255, 0, 0]);
    expect(await look(page, 'preview', [])).toMatchObject({ width: 600, height: 900 });
  },
);

/**
 * Not every browser has WebGPU in its workers. The worker for images starts
 * with a script that takes it away, and tells which contexts are used instead.
 */
function withoutWebGpu() {
  const before = `
    Object.defineProperty(navigator, 'gpu', { value: undefined });
    const { getContext } = OffscreenCanvas.prototype;
    OffscreenCanvas.prototype.getContext = function (type, ...rest) {
      new BroadcastChannel('contexts').postMessage(type);
      return getContext.call(this, type, ...rest);
    };`;
  new BroadcastChannel('contexts').addEventListener('message', ({ data }) => {
    sessionStorage.setItem('contexts', `${sessionStorage.getItem('contexts') ?? ''} ${data}`);
  });
  const toUrl = (script: string) =>
    URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
  window.Worker = class extends Worker {
    constructor(url: URL | string, options?: WorkerOptions) {
      const isForImages = String(url).includes('images.worker');
      const both = () =>
        toUrl(`import '${toUrl(before)}'; import '${new URL(url, location.href)}';`);
      super(isForImages ? both() : url, options);
    }
  };
}

for (const backend of ['webgpu', 'webgl2']) {
  test(
    `a RAW looks like on the edit page before any edit, with ${backend}`,
    { tag: '@once' },
    async ({ page }, info) => {
      await logIn(page);
      if (backend === 'webgl2') await page.addInitScript(withoutWebGpu);
      const raw = makeDng({ capturedAt: EVENING, orientation: 6 });
      const file = path.join(writeFiles(info, { 'a.dng': raw }), 'a.dng');
      await page.goto('./edit?backend=webgpu');
      await page.waitForFunction(() => window.__anthotype?.getState().busy === false);
      await page.locator('#file').setInputFiles(file);
      await page.waitForFunction(() => window.__anthotype.getState().photo !== null);
      // The middle of some patches of the chart, see crates/samples. It is turned.
      const places = [0, 1, 2, 3].flatMap((x) =>
        [0, 2, 5].map((y): [number, number] => [(x + 0.5) / 4, (y + 0.5) / 6]),
      );
      const edit = await page.evaluate(async (places) => {
        const { width, height, rgba8 } = await window.__anthotype.readPixels();
        const colors = places.map(([x, y]) => {
          const at = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
          return [...rgba8.slice(at, at + 3)];
        });
        return { width, height, colors };
      }, places);

      await open(page);
      await choose(page, info, { 'a.dng': raw });
      await importNow(page).click();
      await waitUntilSafe(page);
      const preview = await look(page, 'preview', places);
      expect(preview).toMatchObject({ width: edit.width, height: edit.height });
      expect(preview.height).toBeGreaterThan(preview.width);
      if (backend === 'webgl2') {
        expect(await page.evaluate(() => sessionStorage.getItem('contexts'))).toContain('webgl2');
      }
      // The picture is tiny, so WebP mixes the colors of small patches a little more.
      for (const [index, color] of edit.colors.entries()) {
        expectColor(preview.colors[index], color, 20);
      }
    },
  );
}

test('what cannot be drawn is backed up all the same', { tag: '@once' }, async ({ page }, info) => {
  await logIn(page);
  await open(page);
  const files = {
    'IMG_1.HEIC': Buffer.from(makeHeic({ capturedAt: EVENING })),
    'broken.jpg': Buffer.from('not a picture'),
    'damaged.dng': readFileSync(samplePath('damaged.dng')),
    'x-trans.dng': readFileSync(samplePath('x-trans.dng')),
  };
  await choose(page, info, files);
  await importNow(page).click();
  await waitUntilSafe(page);
  await expect(photos(page)).toHaveCount(4);
  await expect(photos(page).filter({ hasText: 'IMG_1.HEIC' })).toHaveAccessibleName(
    '2026 年 12 月 24 日 週四 18:30，IMG_1.HEIC，不能顯示',
  );
  await expect(photos(page).filter({ hasText: 'x-trans.dng' })).toHaveAccessibleName(/不能顯示$/);
  for (const { name, hash, stored: isStored } of stored()) {
    expect(isStored).toBe(1);
    expect(await download(page, hash)).toBe(sha256(files[name as keyof typeof files]));
  }
});

test(
  'the same photos add nothing, also under another name',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const files = {
      'P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING } }),
      'P1.ORF': makeDng({ capturedAt: EVENING }),
      // Without a capture time, the quick look never knows it.
      'scan.dng': makeDng(),
    };
    await choose(page, info, files);
    await importNow(page).click();
    await waitUntilSafe(page);
    const before = stored();
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'PUT') sent.push(request.url());
    });

    await choose(page, info, files);
    await expect(confirm(page).getByRole('button', { name: '新的 1' })).toBeVisible();
    await confirm(page).getByRole('button', { name: '已經在圖庫 1' }).click();
    await expect(confirm(page).getByRole('button', { name: /P1\.JPG/ })).toBeDisabled();
    await importNow(page).click();
    await waitUntilSafe(page);

    await choose(page, info, { 'copy of P1.jpg': files['P1.JPG'] });
    await importNow(page).click();
    await waitUntilSafe(page);
    await page.getByRole('button', { name: '已備份' }).click();
    await expect(
      page.getByText('1 個檔案的內容已經在圖庫，沒有再傳一次：copy of P1.jpg'),
    ).toBeVisible();
    expect(stored()).toEqual(before);
    expect(sent).toEqual([]);
    expect(await copies(page)).toEqual([]);
    await expect(photos(page)).toHaveCount(2);
  },
);

test('a RAW that comes later joins its JPEG', { tag: '@parked' }, async ({ page }, info) => {
  await logIn(page);
  await open(page);
  const jpeg = await drawJpeg(page, { exif: { capturedAt: EVENING } });
  await choose(page, info, { 'P1.JPG': jpeg });
  await importNow(page).click();
  await waitUntilSafe(page);
  await choose(page, info, { 'P1.JPG': jpeg, 'P1.ORF': makeDng({ capturedAt: EVENING }) });
  const cell = confirm(page).getByRole('button', { name: /P1\.JPG/ });
  await expect(cell).toContainText('JPG 已在圖庫');
  await importNow(page).click();
  await waitUntilSafe(page);
  await expect(photos(page)).toHaveCount(1);
  expect(stored().map(({ name }) => name)).toEqual(['P1.JPG', 'P1.ORF']);
  // The picture from the camera stays.
  expectColor((await look(page, 'thumbnail', [[0.2, 0.5]])).colors[0], [0xcc, 0x33, 0x33]);
});

test('choosing: many files, and folders only on a computer', async ({ page, isMobile }, info) => {
  await logIn(page);
  await open(page);
  // The empty library leads there.
  await expect(page.getByRole('heading', { name: '還沒有照片' })).toBeVisible();
  const start = page.getByRole('button', { name: '選擇照片' });
  if (isMobile) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), start.click()]);
    expect(chooser.isMultiple()).toBe(true);
    // Android hides RAW files behind it.
    expect(await chooser.element().getAttribute('accept')).toBeNull();
    await expect(page.getByRole('button', { name: '選資料夾' })).toHaveCount(0);
    return;
  }
  await start.click();
  const [many] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '選檔案' }).click(),
  ]);
  expect(many.isMultiple()).toBe(true);
  await many.setFiles([]);

  const card = writeFiles(info, {
    'DCIM/100OLYMP/P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING } }),
    'DCIM/100OLYMP/P1.ORF': makeDng({ capturedAt: EVENING }),
    'DCIM/100OLYMP/._P1.JPG': Buffer.from('macOS'),
    'DCIM/101OLYMP/P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }),
    'DCIM/101OLYMP/P2.MOV': Buffer.from('a video'),
    '.Trashes/P3.JPG': Buffer.from('gone'),
  });
  await start.click();
  const [folder] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '選資料夾' }).click(),
  ]);
  await folder.setFiles(card);
  await expect(confirm(page).getByRole('heading')).toHaveText('選了 2 張');
  await expect(confirm(page)).toContainText('略過 1 個影片');
  await importNow(page).click();
  await waitUntilSafe(page);
  await expect(photos(page)).toHaveCount(2);
  expect(stored()).toHaveLength(3);
});

test(
  'a card with thousands of photos can be looked through',
  { tag: '@parked' },
  async ({ page, isMobile }, info) => {
    test.skip(isMobile, 'a phone does not choose folders');
    await logIn(page);
    await open(page);
    const amount = 3000;
    const files: Files = {};
    for (let index = 0; index < amount; index++) {
      const [minute, second] = [Math.floor(index / 60), index % 60];
      const time = [18, minute, second].map((part) => String(part).padStart(2, '0')).join(':');
      // Only the header is read here.
      files[`DCIM/P${index}.JPG`] = jpegWithExif(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), {
        capturedAt: `2026:12:24 ${time}`,
      });
    }
    const card = writeFiles(info, files);
    const start = Date.now();
    await page.getByLabel('要匯入的資料夾').first().setInputFiles(card);
    await expect(confirm(page)).toBeVisible();
    const visible = Date.now() - start;
    await expect(confirm(page).getByRole('heading')).toHaveText(/^選了 3,?000 張$/, {
      timeout: 30_000,
    });
    console.log(
      `${amount} files: the screen after ${visible} ms, all after ${Date.now() - start} ms`,
    );
    const cells = confirm(page).getByRole('group', { name: '選到的照片' }).getByRole('button');
    expect(await cells.count()).toBeLessThan(200);
    await expect(importNow(page)).toHaveText(/3,?000 張/);
  },
);

test(
  'without capture times, files of different folders stay apart',
  { tag: '@parked' },
  async ({ page, isMobile }, info) => {
    test.skip(isMobile, 'a phone does not choose folders');
    await logIn(page);
    await open(page);
    const card = writeFiles(info, {
      'A/P1.JPG': await drawJpeg(page, { left: '#111' }),
      'A/P1.ORF': makeDng({}, 1),
      'B/P1.JPG': await drawJpeg(page, { left: '#222' }),
      'B/P1.ORF': makeDng({}, 2),
    });
    await page.getByLabel('要匯入的資料夾').first().setInputFiles(card);
    await expect(confirm(page).getByRole('heading')).toHaveText('選了 2 張');
    await importNow(page).click();
    await waitUntilSafe(page);
    await expect(photos(page)).toHaveCount(2);
    const byPhoto = Map.groupBy(stored(), ({ photo_id }) => photo_id);
    expect([...byPhoto.values()].map((files) => files.map(({ name }) => name))).toEqual([
      ['P1.JPG', 'P1.ORF'],
      ['P1.JPG', 'P1.ORF'],
    ]);
  },
);

test(
  'the screen comes before the answers, and photos can be left out',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route('**/api/files/check', async (route) => {
      await held;
      await route.continue();
    });
    const folder = writeFiles(info, {
      'P1.dng': makeDng({ capturedAt: EVENING }, 12 * MB),
      'P2.dng': makeDng({ capturedAt: LATER }, 30 * MB),
    });
    await page
      .getByLabel('要匯入的檔案')
      .first()
      .setInputFiles(['P1.dng', 'P2.dng'].map((name) => path.join(folder, name)));
    await expect(confirm(page).getByRole('heading')).toHaveText(/^正在看檔案 \d \/ 2$/);
    await expect(importNow(page)).toBeDisabled();
    answer();
    await expect(confirm(page).getByRole('heading')).toHaveText('選了 2 張');
    await expect(confirm(page)).toContainText('約 45 MB');
    const large = confirm(page).getByRole('button', { name: /P2\.dng/ });
    await expect(large).toHaveAttribute('aria-pressed', 'true');
    await large.click();
    await expect(large).toHaveAttribute('aria-pressed', 'false');
    await expect(confirm(page)).toContainText('約 13 MB');
    await importNow(page).click();
    await waitUntilSafe(page);
    expect(stored().map(({ name }) => name)).toEqual(['P1.dng']);

    // Going back leaves the screen and not the page.
    await choose(page, info, { 'P3.dng': makeDng({ capturedAt: LATER }) });
    await page.goBack();
    await expect(confirm(page)).toHaveCount(0);
    await expect(photos(page)).toHaveCount(1);
  },
);

test('new photos are there at once, and still after a reload or a logout', async ({
  page,
  isMobile,
}, info) => {
  await fillCloud({ photos: 60 });
  await logIn(page);
  await open(page);
  await page.route('**/api/files/*', (route) =>
    route.request().method() === 'PUT' ? new Promise(() => {}) : route.continue(),
  );
  await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
  await importNow(page).click();
  await expect(page.getByText(isMobile ? '已經存好，開始上傳' : '可以拔掉記憶卡了')).toBeVisible();
  const mine = page.getByRole('button', { name: /12 月 24 日 週四 19:00，還沒備份/ });
  const isShown = () =>
    expect
      .poll(() => mine.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(300);
  await isShown();
  await page.reload();
  await isShown();
  await page.getByRole('button', { name: '0 / 1' }).click();
  const panel = page.getByRole('dialog', { name: '備份' });
  await expect(panel).toContainText(
    isMobile ? '上傳時請讓這一頁開著' : '關掉這一頁也沒關係，下次打開會接著傳',
  );
  await page.keyboard.press('Escape');

  await openMenu(page);
  await page.getByRole('button', { name: '登出' }).click();
  await expect(page.getByRole('alert')).toContainText('還有 1 張照片沒有上傳');
  await page.getByRole('button', { name: '還是要登出' }).click();
  await expect(page.getByRole('button', { name: '用 passkey 登入' })).toBeVisible();
  // Nobody sees it now, but it must not be lost.
  await expect(photos(page)).toHaveCount(0);
  expect(await copies(page)).toHaveLength(1);
  await page.unroute('**/api/files/*');
  await asAfterSetup(page);
  await page.reload();
  await page.getByRole('button', { name: '用 passkey 登入' }).click();
  await waitUntilSafe(page);
  expect(await copies(page)).toEqual([]);
  expect(stored().find(({ name }) => name === 'P1.JPG')?.stored).toBe(1);
});

test(
  'an upload goes on after a reload with the parts that are missing',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const raw = makeDng({ capturedAt: EVENING }, 20 * MB);
    const parts: string[] = [];
    const held = Promise.withResolvers<void>();
    let isHeld = true;
    await page.route('**/api/uploads/*/parts/*', async (route) => {
      const number = route.request().url().split('/').at(-1) as string;
      if (isHeld && number === '2') {
        held.resolve();
        return new Promise(() => {});
      }
      parts.push(number);
      await route.continue();
    });
    await choose(page, info, { 'P1.dng': raw });
    await importNow(page).click();
    await held.promise;
    expect(parts).toEqual(['1']);
    isHeld = false;
    await page.reload();
    await waitUntilSafe(page);
    expect(parts).toEqual(['1', '2', '3']);
    const [file] = stored();
    expect(file?.hash).toBe(sha256(raw));
    expect(await download(page, file?.hash ?? '')).toBe(file?.hash);
    expect(await copies(page)).toEqual([]);
  },
);

test(
  'an upload goes on when the network is back',
  { tag: '@once' },
  async ({ page, context }, info) => {
    await logIn(page);
    await open(page);
    const files = {
      'P1.dng': makeDng({ capturedAt: EVENING }, 10 * MB),
      'P2.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }),
    };
    await choose(page, info, files);
    await context.setOffline(true);
    await importNow(page).click();
    await waitUntilCopied(page);
    await expect(photos(page)).toHaveCount(2);
    await page.getByRole('button', { name: '0 / 2' }).click();
    await expect(page.getByText('連不到伺服器，連上後會接著傳')).toBeVisible();
    expect(await copies(page)).toHaveLength(2);
    await context.setOffline(false);
    await waitUntilSafe(page);
    expect(stored().map(({ stored }) => stored)).toEqual([1, 1]);
    // Photos without a thumbnail show their file name.
    await expect(page.getByRole('button', { name: /P[12]\./ })).toHaveCount(0);
  },
);

test(
  'an expired login is renewed over the page, and the upload goes on',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await choose(page, info, { 'P1.dng': makeDng({ capturedAt: EVENING }, 20 * MB) });
    await asAfterSetup(page);
    const second = page.waitForRequest(/parts\/2$/);
    await page.route('**/parts/1', async (route) => {
      const response = await route.fetch();
      expireSessions();
      await route.fulfill({ response });
    });
    await importNow(page).click();
    await second;
    const dialog = page.getByRole('dialog', { name: '登入已經過期' });
    await expect(dialog).toBeVisible();
    await expect(photos(page)).toHaveCount(1);
    await dialog.getByRole('button', { name: '用 passkey 登入' }).click();
    await waitUntilSafe(page);
    expect(stored()[0]?.stored).toBe(1);
  },
);

test(
  'one bad file does not stop the others, and can be tried again',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const bad = await drawJpeg(page, { exif: { capturedAt: EVENING }, left: '#0a0' });
    const files = {
      'P1.JPG': bad,
      'P2.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }),
      'P3.dng': makeDng({ capturedAt: LATER }),
    };
    const address = `**/api/files/${sha256(bad)}`;
    await page.route(address, (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill(failure('UPLOAD_CORRUPT', 422))
        : route.continue(),
    );
    await choose(page, info, files);
    await importNow(page).click();
    await page.getByRole('button', { name: '1 個失敗' }).click({ timeout: 30_000 });
    const panel = page.getByRole('dialog', { name: '備份' });
    await expect(panel.getByRole('alert')).toContainText('1 個檔案沒有傳上去');
    await expect(panel.getByRole('alert')).toContainText('P1.JPG');
    await expect(panel).not.toContainText('所有照片都備份好了');
    expect(stored().map(({ name, stored }) => [name, stored])).toEqual([
      ['P1.JPG', 0],
      ['P2.JPG', 1],
      ['P3.dng', 1],
    ]);
    await expect(page.getByRole('button', { name: /18:30，沒有傳上去/ })).toBeAttached();
    // Only this one is still needed here.
    expect(await copies(page)).toHaveLength(1);
    await page.unroute(address);
    await panel.getByRole('button', { name: '再試一次' }).click();
    await waitUntilSafe(page);
    await expect(panel).toContainText('所有照片都備份好了');
    expect(await copies(page)).toEqual([]);
  },
);

test('uploads can be paused, also over a reload', { tag: '@parked' }, async ({ page }, info) => {
  await logIn(page);
  await open(page);
  const second = page.waitForRequest(/parts\/2$/);
  await page.route('**/parts/2', () => new Promise(() => {}));
  await choose(page, info, { 'P1.dng': makeDng({ capturedAt: EVENING }, 20 * MB) });
  await importNow(page).click();
  await second;
  await page.getByRole('button', { name: '0 / 1' }).click();
  await page.getByRole('button', { name: '暫停' }).click();
  await expect(page.getByText('0 / 1，已經暫停')).toBeVisible();
  await page.unroute('**/parts/2');
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/uploads/')) requests.push(request.url());
  });
  await page.reload();
  await page.getByRole('button', { name: '暫停' }).click();
  await expect(page.getByText('0 / 1，已經暫停')).toBeVisible();
  expect(requests).toEqual([]);
  await page.getByRole('button', { name: '繼續' }).click();
  await waitUntilSafe(page);
});

test(
  'what the cloud has lost or cannot do for a moment is sent again',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    // Each of them once. The Worker does not know that it has said it.
    const answers: [string, string, number][] = [
      ['**/api/files', 'DATABASE_BUSY', 503],
      ['**/api/uploads/*', 'FILE_UNKNOWN', 404],
      ['**/api/uploads/*/parts/2', 'UPLOAD_GONE', 410],
      ['**/api/uploads/*/complete', 'UPLOAD_INCOMPLETE', 409],
    ];
    const seen: string[] = [];
    for (const [address, code, status] of answers) {
      await page.route(
        address,
        (route) => {
          seen.push(code);
          return route.fulfill(failure(code, status));
        },
        { times: 1 },
      );
    }
    const raw = makeDng({ capturedAt: EVENING }, 20 * MB);
    await choose(page, info, { 'P1.dng': raw });
    await importNow(page).click();
    await waitUntilSafe(page);
    expect(seen.toSorted()).toEqual(answers.map(([, code]) => code).toSorted());
    const [file] = stored();
    expect(await download(page, file?.hash ?? '')).toBe(sha256(raw));
    expect(await copies(page)).toEqual([]);
  },
);

test(
  'at the daily limit, files stay and the cloud is not asked all the time',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    let asked = 0;
    // What Cloudflare itself answers then is a page.
    await page.route('**/api/files', (route) => {
      asked++;
      return route.fulfill({ status: 429, contentType: 'text/html', body: 'error code: 1027' });
    });
    const files: Files = {};
    for (let index = 0; index < 5; index++) {
      const exif = { capturedAt: `2026:12:24 18:30:0${index}` };
      files[`P${index}.JPG`] = await drawJpeg(page, { exif });
    }
    await choose(page, info, files);
    await importNow(page).click();
    await page.waitForFunction(() => window.__library.getState().imports.uploading?.trouble);
    await page.getByRole('button', { name: '0 / 5' }).click();
    await expect(page.getByText('雲端暫時不能用，之後會自動再試')).toBeVisible();
    const before = asked;
    // Without waiting, there would be hundreds.
    await page.waitForTimeout(3000);
    expect(asked - before).toBeLessThan(4);
    expect(await imports(page)).toMatchObject({ uploading: { failed: [] } });
    expect(await copies(page)).toHaveLength(5);
    await page.unroute('**/api/files');
    await page.reload();
    await waitUntilSafe(page);
    expect(stored()).toHaveLength(5);
  },
);

/** How much this page may keep on the device. */
async function limitSpace(page: Page, bytes: number | null) {
  const session = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  await session.send('Storage.overrideQuotaForOrigin', {
    origin,
    ...(bytes !== null && { quotaSize: bytes }),
  });
}

test(
  'without enough space, it says how much is missing before it starts',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await limitSpace(page, 120 * MB);
    await choose(page, info, { 'P1.dng': makeDng({ capturedAt: EVENING }, 40 * MB) });
    // 42 MB for the file, 2 MB for its pictures and 100 MB that stay free.
    await expect(confirm(page).getByRole('alert')).toHaveText(/空間不夠，還差 1[89] MB/);
    await expect(importNow(page)).toBeDisabled();
    await confirm(page)
      .getByRole('button', { name: /P1\.dng/ })
      .click();
    await expect(confirm(page).getByRole('alert')).toHaveCount(0);
    expect(await copies(page)).toEqual([]);
  },
);

test(
  'when the space runs out on the way, it says what is not here',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await choose(page, info, {
      'P2.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }),
      'P1.dng': makeDng({ capturedAt: EVENING }, 40 * MB),
    });
    await limitSpace(page, 20 * MB);
    await importNow(page).click();
    await page.getByRole('button', { name: '1 個沒匯入' }).click();
    const problem = page.getByRole('dialog', { name: '備份' }).getByRole('alert');
    await expect(problem).toContainText('1 個檔案沒有匯入');
    await expect(problem).toContainText('P1.dng');
    await expect(problem).toContainText('這台裝置的空間不夠');
    await expect(page.getByText('可以拔掉記憶卡')).toHaveCount(0);
    await limitSpace(page, null);
    await page.getByRole('button', { name: '再試一次' }).click();
    await waitUntilSafe(page);
    expect(stored().map(({ name, stored }) => [name, stored])).toEqual([
      ['P1.dng', 1],
      ['P2.JPG', 1],
    ]);
  },
);

test(
  'files that cannot be read are named, and the card is not called done',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const files = {
      'P1.dng': makeDng({ capturedAt: EVENING }),
      'P2.dng': makeDng({ capturedAt: LATER }),
    };
    await choose(page, info, files);
    // As if someone had pulled out the card.
    rmSync(info.outputPath('card/P1.dng'));
    await importNow(page).click();
    await page.getByRole('button', { name: '1 個沒匯入' }).click();
    const problem = page.getByRole('dialog', { name: '備份' }).getByRole('alert');
    await expect(problem).toContainText('P1.dng');
    await expect(problem).toContainText('讀不到檔案');
    await expect(page.getByText('可以拔掉記憶卡')).toHaveCount(0);
    await expect(page.getByText('所有照片都備份好了')).toHaveCount(0);
    await expect
      .poll(() => stored().map(({ name, stored }) => [name, stored]))
      .toEqual([['P2.dng', 1]]);
  },
);

test(
  'another tab shows what waits, and goes on when the first one is closed',
  { tag: '@parked' },
  async ({ page, context }, info) => {
    await logIn(page);
    await open(page);
    await page.route('**/api/files/*', (route) =>
      route.request().method() === 'PUT' ? new Promise(() => {}) : route.continue(),
    );
    const other = await context.newPage();
    await open(other);
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    await waitUntilCopied(page);
    await expect(photos(other)).toHaveAccessibleName(/還沒備份/);
    // It has not sent anything while the first one is there.
    await page.waitForTimeout(500);
    expect(stored()[0]?.stored).toBe(0);
    await page.close();
    await waitUntilSafe(other);
    expect(stored()[0]?.stored).toBe(1);
    expect(await copies(other)).toEqual([]);
  },
);

test('only what a crash has left behind is removed', { tag: '@once' }, async ({ page }, info) => {
  await logIn(page);
  await open(page);
  await page.route('**/api/files/*', (route) =>
    route.request().method() === 'PUT' ? new Promise(() => {}) : route.continue(),
  );
  await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
  await importNow(page).click();
  await waitUntilCopied(page);
  const [recorded] = await copies(page);
  await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('originals');
    const half = await folder.getFileHandle('half-of-a-file', { create: true });
    const stream = await half.createWritable();
    await stream.write('half');
    await stream.close();
  });
  await page.reload();
  await expect.poll(() => copies(page)).toEqual([recorded]);
});

test(
  'the page can be scrolled while files are read, hashed and decoded',
  { tag: '@parked' },
  async ({ page }, info) => {
    await fillCloud({ photos: 1200 });
    await logIn(page);
    await open(page);
    const files: Files = {};
    for (let index = 0; index < 4; index++) {
      files[`P${index}.dng`] = makeDng({ capturedAt: `2026:12:24 18:30:0${index}` }, 40 * MB);
    }
    files['T.tif'] = Buffer.from(makeTiff(3000, 2000, { capturedAt: LATER }));
    await choose(page, info, files);
    await page.evaluate(() => {
      const tasks: number[] = [];
      Object.assign(window, { __tasks: tasks });
      new PerformanceObserver((list) => {
        tasks.push(...list.getEntries().map(({ duration }) => Math.round(duration)));
      }).observe({ type: 'longtask' });
    });
    await importNow(page).click();
    const steps = await page.evaluate(async () => {
      const main = document.querySelector('main') as HTMLElement;
      let steps = 0;
      while (window.__library.getState().imports.uploading?.photosDone !== 5) {
        main.scrollTop += 40;
        steps++;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return steps;
    });
    await waitUntilSafe(page);
    const tasks = await page.evaluate(() => (window as unknown as { __tasks: number[] }).__tasks);
    console.log(`${info.project.name}: ${steps} frames, long tasks: ${tasks.join(', ')} ms`);
    // Hashing 160 MB alone takes half a second, and a decoder even longer. What
    // is left on the page is drawing, which is slow without a graphics card.
    expect(Math.max(0, ...tasks)).toBeLessThan(250);
    expect(steps).toBeGreaterThan(20);
  },
);

const panel = (page: Page) => page.getByRole('dialog', { name: '備份' });
/** Originals do not arrive until this is called. */
async function holdOriginals(page: Page) {
  const held = Promise.withResolvers<void>();
  await page.route('**/api/files/*', async (route) => {
    if (route.request().method() === 'PUT') await held.promise;
    // The page may be gone by now.
    await route.continue().catch(() => {});
  });
  return held.resolve;
}
const isStored = () => stored().map(({ name, stored }) => [name, stored]);

test(
  'what only waits on this device is not said to be in the library',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const release = await holdOriginals(page);
    const photo = await drawJpeg(page, { exif: { capturedAt: EVENING } });
    await choose(page, info, { 'P1.JPG': photo });
    await importNow(page).click();
    await waitUntilCopied(page);
    await choose(page, info, { 'copy.JPG': photo });
    await importNow(page).click();
    await waitUntilCopied(page);
    await page.getByRole('button', { name: '0 / 1' }).click();
    await expect(panel(page)).toContainText(
      '1 個檔案的內容已經在這台裝置上，還沒上傳，沒有再存一次：copy.JPG',
    );
    await expect(panel(page)).not.toContainText('已經在圖庫');
    release();
    await waitUntilSafe(page);
    await expect(panel(page)).toContainText('1 個檔案的內容已經在圖庫，沒有再傳一次：copy.JPG');
  },
);

test(
  'a large file that the cloud keeps refusing is given up, also after a reload',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    let refused = 0;
    await page.route('**/api/uploads/*/complete', (route) => {
      refused++;
      return route.fulfill(failure('UPLOAD_CORRUPT', 422));
    });
    const files = { 'P1.dng': makeDng({ capturedAt: EVENING }, 9 * MB) };
    await choose(page, info, files);
    await importNow(page).click();
    await expect(page.getByRole('button', { name: '1 個失敗' })).toBeVisible({ timeout: 30_000 });
    expect(refused).toBe(4);
    await page.reload();
    await page.getByRole('button', { name: '1 個失敗' }).click();
    await expect(panel(page).getByRole('alert')).toContainText('P1.dng');
    expect(refused).toBe(4);
    // Someone who asks for it gets one more try, not four.
    await panel(page).getByRole('button', { name: '再試一次' }).click();
    await expect.poll(() => refused).toBe(5);
    await expect(panel(page).getByRole('alert')).toContainText('P1.dng');
    expect(refused).toBe(5);
  },
);

test(
  'importing again replaces a damaged copy on the device',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const photo = await drawJpeg(page, { exif: { capturedAt: EVENING }, left: '#a0a' });
    const address = `**/api/files/${sha256(photo)}`;
    await page.route(address, (route) => route.fulfill(failure('UPLOAD_CORRUPT', 422)));
    await choose(page, info, { 'P1.JPG': photo });
    await importNow(page).click();
    await expect(page.getByRole('button', { name: '1 個失敗' })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('originals');
      for await (const handle of folder.values()) {
        const file = handle as FileSystemFileHandle;
        const { size } = await file.getFile();
        const stream = await file.createWritable();
        await stream.write(new Uint8Array(size));
        await stream.close();
      }
    });
    await page.unroute(address);
    await choose(page, info, { 'P1.JPG': photo });
    await importNow(page).click();
    await waitUntilSafe(page);
    expect(await download(page, sha256(photo))).toBe(sha256(photo));
    expect(await copies(page)).toEqual([]);
  },
);

test(
  'files that were not imported are named until someone deals with them',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const files = {
      'P1.dng': makeDng({ capturedAt: EVENING }),
      'P2.dng': makeDng({ capturedAt: LATER }),
    };
    await choose(page, info, files);
    // As if someone had pulled out the card, which comes back later.
    const card = info.outputPath('card');
    renameSync(card, `${card} is gone`);
    await importNow(page).click();
    const button = page.getByRole('button', { name: '2 個沒匯入' });
    await expect(button).toBeVisible();

    await choose(page, info, { 'P3.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    await expect.poll(isStored).toEqual([['P3.JPG', 1]]);
    await button.click();
    await expect(panel(page).getByRole('alert')).toContainText('P1.dng');
    await expect(page.getByText('可以拔掉記憶卡')).toHaveCount(0);
    await expect(page.getByText('所有照片都備份好了')).toHaveCount(0);

    await page.reload();
    await button.click();
    await expect(panel(page).getByRole('alert')).toContainText('P2.dng、P1.dng');
    await expect(panel(page).getByRole('alert')).toContainText('先不要');
    // The page has lost its access to them.
    await expect(panel(page).getByRole('button', { name: '再試一次' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page
      .getByLabel('要匯入的檔案')
      .first()
      .setInputFiles(path.join(`${card} is gone`, 'P1.dng'));
    await importNow(page).click();
    await page.getByRole('button', { name: '1 個沒匯入' }).click();
    await expect(panel(page).getByRole('alert')).not.toContainText('P1.dng');
    await panel(page).getByRole('button', { name: '知道了' }).click();
    await expect(panel(page)).toContainText('所有照片都備份好了');
    await page.reload();
    await expect(page.getByRole('button', { name: '已備份' })).toBeVisible();
  },
);

test(
  'a page that is closed while it copies says later what is not here',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await page.route('**/web-hash*', () => new Promise(() => {}));
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    await expect(page.getByRole('button', { name: '匯入中' })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: '1 個沒匯入' }).click();
    await expect(panel(page).getByRole('alert')).toContainText('P1.JPG');
    await expect(panel(page).getByRole('alert')).toContainText('匯入到一半');
  },
);

test(
  'copying does not wait forever for a program that did not load',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    let failures = 0;
    await page.route('**/save.worker*', (route) => {
      failures++;
      return route.abort();
    });
    const files = { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) };
    await choose(page, info, files);
    await expect.poll(() => failures).toBe(1);
    await importNow(page).click();
    await page.getByRole('button', { name: '1 個沒匯入' }).click();
    await expect(panel(page).getByRole('alert')).toContainText('P1.JPG');
    await expect(panel(page).getByRole('alert')).toContainText('程式沒有載入');
    await expect(page.getByText('有 1 個檔案沒有匯入')).toBeVisible();
    await expect(page.getByText('正在匯入，可以繼續看照片')).toHaveCount(0);
    await page.unroute('**/save.worker*');
    await panel(page).getByRole('button', { name: '再試一次' }).click();
    await waitUntilSafe(page);
    expect(isStored()).toEqual([['P1.JPG', 1]]);
  },
);

test(
  'pictures that the cloud does not take never stop the original',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await page.route('**/api/photos/*/*?hash=*', (route) =>
      route.fulfill(failure('STORAGE_FAILED')),
    );
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    await expect.poll(isStored).toEqual([['P1.JPG', 1]]);
    await page.getByRole('button', { name: '1 張缺預覽' }).click({ timeout: 30_000 });
    const problem = panel(page).getByRole('alert');
    await expect(problem).toContainText('1 張照片缺縮圖或預覽圖');
    await expect(problem).toContainText('原檔已經在雲端');
    await expect(panel(page)).not.toContainText('沒有傳上去');
    await expect(panel(page)).not.toContainText('還在這台裝置上');
    await expect(panel(page)).toContainText('所有照片都備份好了');
    await expect(photos(page)).toHaveAccessibleName(
      /^2026 年 12 月 24 日 週四 19:00(?!.*還沒備份)/,
    );
    expect(await copies(page)).toEqual([]);
    await page.unroute('**/api/photos/*/*?hash=*');
    await panel(page).getByRole('button', { name: '再試一次' }).click();
    await expect(page.getByRole('button', { name: '已備份' })).toBeAttached();
    expect(await look(page, 'preview', [])).toMatchObject({ width: 300, height: 200 });
  },
);

test(
  'pictures that cannot be read never stop the original',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    // Only the pictures are hashed in the page itself.
    await page.addInitScript(() => {
      SubtleCrypto.prototype.digest = () =>
        Promise.reject(new DOMException('', 'NotReadableError'));
    });
    await open(page);
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    await waitUntilSafe(page);
    expect(isStored()).toEqual([['P1.JPG', 1]]);
    expect(await copies(page)).toEqual([]);
  },
);

test(
  'without the decoder, the original is backed up and its pictures come later',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    let isThere = false;
    await page.route('**/web-decoder*', (route) => (isThere ? route.continue() : route.abort()));
    await choose(page, info, { 'P1.dng': makeDng({ capturedAt: EVENING }) });
    await importNow(page).click();
    await expect.poll(isStored).toEqual([['P1.dng', 1]]);
    await page.getByRole('button', { name: '已備份' }).click();
    await expect(panel(page)).toContainText('1 個檔案的縮圖和預覽圖還沒做');
    // They can only be made from it.
    expect(await copies(page)).toHaveLength(1);
    isThere = true;
    await page.reload();
    await expect.poll(() => copies(page)).toEqual([]);
    await expect(photos(page).locator('img')).toHaveCount(1);
    expect((await look(page, 'preview', [])).width).toBeGreaterThan(0);
  },
);

test(
  'closing the page while a picture is made does not count against the file',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    let stuck = 0;
    let isStuck = true;
    await page.route('**/web-decoder*', (route) => {
      if (!isStuck) return route.continue();
      stuck++;
      return new Promise(() => {});
    });
    await choose(page, info, { 'P1.dng': makeDng({ capturedAt: EVENING }) });
    await importNow(page).click();
    for (let time = 1; time <= 3; time++) {
      await expect.poll(() => stuck).toBe(time);
      await page.reload();
    }
    isStuck = false;
    await page.reload();
    await waitUntilSafe(page);
    expect((await look(page, 'preview', [])).width).toBeGreaterThan(0);
  },
);

test(
  'photos can be chosen before the library has finished loading',
  { tag: '@parked' },
  async ({ page }, info) => {
    await fillCloud({ photos: 60 });
    await logIn(page);
    await page.route('**/api/photos/*/thumbnail/*', () => new Promise(() => {}));
    await page.goto('./');
    await expect(photos(page).first()).toBeVisible();
    expect((await imports(page)).uploading).toBeNull();
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await expect(confirm(page).getByRole('alert')).toHaveCount(0);
    await importNow(page).click();
    await expect.poll(() => stored().find(({ name }) => name === 'P1.JPG')?.stored).toBe(1);
  },
);

test('it says when it cannot know what still waits here', { tag: '@parked' }, async ({ page }) => {
  await logIn(page);
  await page.addInitScript(() => {
    // oxlint-disable-next-line typescript/unbound-method
    const { open } = IDBFactory.prototype;
    IDBFactory.prototype.open = function (name, ...rest) {
      if (name === 'anthotype-uploads' && !sessionStorage.getItem('repaired')) {
        throw new DOMException('', 'UnknownError');
      }
      return open.call(this, name, ...rest);
    };
  });
  await page.goto('./');
  await page.getByRole('button', { name: '備份有問題' }).click();
  await expect(panel(page).getByRole('alert')).toContainText('不知道這台裝置上還有沒有');
  await expect(panel(page)).not.toContainText('所有照片都備份好了');
  await page.evaluate(() => sessionStorage.setItem('repaired', '1'));
  await panel(page).getByRole('button', { name: '再試一次' }).click();
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => (await imports(page)).uploading).not.toBeNull();
});

test(
  'strange times and shapes do not keep a photo from being backed up',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await choose(page, info, {
      'clock.JPG': await drawJpeg(page, { exif: { capturedAt: '9999:12:31 23:59:59' } }),
      'line.JPG': await drawJpeg(page, { width: 3000, height: 1, exif: { capturedAt: EVENING } }),
      'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }),
    });
    await expect(confirm(page)).not.toContainText('連不到圖庫');
    await importNow(page).click();
    await waitUntilSafe(page);
    expect(isStored()).toEqual([
      ['P1.JPG', 1],
      ['clock.JPG', 1],
      ['line.JPG', 1],
    ]);
  },
);

/** As if someone had pressed the button. */
const pause = (page: Page) => page.evaluate(() => localStorage.setItem('uploads-paused', '1'));

/** Puts these files into the library. Afterwards, this device knows nothing about them. */
async function importBefore(page: Page, info: TestInfo, files: Files) {
  await choose(page, info, files);
  await importNow(page).click();
  await waitUntilSafe(page);
}

test(
  'what the library has already leaves the device soon, also during a pause',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const known = await drawJpeg(page, { exif: { capturedAt: EVENING }, left: '#123' });
    await importBefore(page, info, { 'P1.JPG': known });
    const before = stored();
    await pause(page);
    await page.reload();
    await choose(page, info, {
      'copy of P1.JPG': known,
      'P2.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }),
    });
    await importNow(page).click();
    await waitUntilCopied(page);
    await expect.poll(() => copies(page)).toHaveLength(1);
    await page.getByRole('button', { name: '暫停' }).click();
    await expect(panel(page)).toContainText(
      '1 個檔案的內容已經在圖庫，沒有再傳一次：copy of P1.JPG',
    );
    await expect(photos(page)).toHaveCount(2);
    // The new one still waits.
    expect(stored()).toEqual(before);
  },
);

test(
  'without a network, that happens as soon as it is back',
  { tag: '@parked' },
  async ({ page, context }, info) => {
    await logIn(page);
    await open(page);
    const known = await drawJpeg(page, { exif: { capturedAt: EVENING }, left: '#321' });
    await importBefore(page, info, { 'P1.JPG': known });
    await pause(page);
    await page.reload();
    await page.waitForFunction(() => window.__library?.getState().imports.uploading);
    await choose(page, info, { 'copy of P1.JPG': known });
    await context.setOffline(true);
    await importNow(page).click();
    await waitUntilCopied(page);
    expect(await copies(page)).toHaveLength(1);
    await expect(page.getByRole('button', { name: '已備份' })).toHaveCount(0);
    await context.setOffline(false);
    await expect.poll(() => copies(page)).toEqual([]);
    await expect(page.getByRole('button', { name: '已備份' })).toBeVisible();
  },
);

test(
  'a RAW that waits is shown with its JPEG, which then does not count as backed up',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await importBefore(page, info, {
      'P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING } }),
    });
    await expect(photos(page)).not.toHaveAccessibleName(/還沒備份/);
    await pause(page);
    await page.reload();
    await choose(page, info, { 'P1.ORF': makeDng({ capturedAt: EVENING }) });
    await importNow(page).click();
    await waitUntilCopied(page);
    await expect(photos(page)).toHaveCount(1);
    await expect(photos(page)).toHaveAccessibleName(/18:30，還沒備份/);
    // Its files say which one it is.
    await photos(page).click();
    await page.getByRole('button', { name: '資訊' }).click();
    const files = page.getByRole('region', { name: '資訊' }).getByRole('listitem');
    await expect(files).toContainText([/P1\.JPG.*已備份/, /P1\.ORF.*還沒備份/]);
    expect(stored().map(({ name }) => name)).toEqual(['P1.JPG']);
  },
);

test(
  'with an expired login, photos that only this device has are still shown',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    // Nothing reaches the cloud, not even the names.
    await page.route('**/api/files', (route) => route.abort());
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING } }) });
    await importNow(page).click();
    await expect(photos(page).locator('img')).toHaveCount(1);
    await asAfterSetup(page);
    expireSessions();
    await page.reload();
    const dialog = page.getByRole('dialog', { name: '登入已經過期' });
    await expect(dialog).toContainText('這一頁的內容都還在');
    await expect(photos(page)).toHaveCount(1);
    await expect(page.getByText('還沒有照片')).toHaveCount(0);
    await page.unroute('**/api/files');
    await dialog.getByRole('button', { name: '用 passkey 登入' }).click();
    await waitUntilSafe(page);
  },
);

test(
  'while files are copied, nobody is told to close the page',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    await page.route('**/web-hash*', () => new Promise(() => {}));
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    await page.getByRole('button', { name: '匯入中' }).click();
    await expect(panel(page)).toContainText('匯入完之前，請不要關掉這一頁');
    await expect(panel(page)).not.toContainText('下次打開會接著傳');
  },
);

test(
  'pressing twice imports once and stays on the page',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await page.goto('./edit');
    await open(page);
    const files = { 'P1.dng': makeDng({ capturedAt: EVENING }) };
    /** Faster than the browser goes back. */
    const pressTwice = (name: string) =>
      confirm(page)
        .getByRole('button', { name })
        .evaluate((button: HTMLElement) => {
          button.click();
          button.click();
        });
    await choose(page, info, files);
    await pressTwice('取消匯入');
    await expect(confirm(page)).toHaveCount(0);
    await choose(page, info, files);
    await expect(importNow(page)).toBeEnabled();
    await pressTwice('匯入 1 張');
    await waitUntilCopied(page);
    expect((await imports(page)).copying).toMatchObject({ photos: 1, photosDone: 1 });
    await waitUntilSafe(page);
    await expect(photos(page)).toHaveCount(1);
  },
);

test(
  'it does not say that uploading starts when it does not',
  { tag: '@parked' },
  async ({ page, context, isMobile }, info) => {
    await logIn(page);
    await open(page);
    await pause(page);
    await page.reload();
    await page.waitForFunction(() => window.__library?.getState().imports.uploading);
    const card = '可以拔掉記憶卡了';
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING } }) });
    await importNow(page).click();
    await expect(page.getByText(isMobile ? '已經存好，上傳暫停中' : card)).toBeVisible();
    await page.getByRole('button', { name: '暫停' }).click();
    await page.getByRole('button', { name: '繼續' }).click();
    await waitUntilSafe(page);
    await page.keyboard.press('Escape');
    await choose(page, info, { 'P2.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await context.setOffline(true);
    await importNow(page).click();
    await expect(page.getByText(isMobile ? '已經存好，連上網路後會上傳' : card)).toBeVisible();
    await context.setOffline(false);
    await waitUntilSafe(page);
  },
);

test(
  'a RAW that was announced before anyone could try it is corrected',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    let isThere = false;
    await page.route('**/web-decoder*', (route) => (isThere ? route.continue() : route.abort()));
    await choose(page, info, { 'x-trans.dng': readFileSync(samplePath('x-trans.dng')) });
    await importNow(page).click();
    await expect.poll(isStored).toEqual([['x-trans.dng', 1]]);
    isThere = true;
    await page.reload();
    await expect.poll(() => copies(page)).toEqual([]);
    const displayable = () =>
      withDatabase((database) => database.prepare('SELECT displayable FROM photos').get());
    await expect.poll(displayable).toEqual({ displayable: 0 });
    await expect(photos(page)).toHaveAccessibleName(/x-trans\.dng，不能顯示$/);
    // It was not a duplicate, only announced twice.
    expect((await imports(page)).uploading?.duplicates).toEqual([]);
  },
);

test('the screen for the import can load later', { tag: '@parked' }, async ({ page }, info) => {
  await logIn(page);
  await open(page);
  const findPart = await losePart(page, 'Confirm');
  const folder = writeFiles(info, {
    'P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING } }),
  });
  await page.getByLabel('要匯入的檔案').first().setInputFiles(path.join(folder, 'P1.JPG'));
  await expect(page.getByRole('alert')).toContainText('程式沒有載入');
  await page.getByRole('button', { name: '關閉' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByLabel('要匯入的檔案').first().setInputFiles(path.join(folder, 'P1.JPG'));
  await expect(page.getByRole('alert')).toContainText('程式沒有載入');
  await findPart();
  await page.getByRole('button', { name: '再試一次' }).click();
  // Some browsers can only load it after the page has opened again.
  await expect(async () => {
    if (!(await confirm(page).isVisible())) {
      await page.getByLabel('要匯入的檔案').first().setInputFiles(path.join(folder, 'P1.JPG'));
    }
    await expect(importNow(page)).toBeEnabled({ timeout: 2000 });
  }).toPass();
  await importNow(page).click();
  await waitUntilSafe(page);
});

/** Imports a file whose copy then disappears, like after the browser has cleaned up. */
async function loseCopy(page: Page, info: TestInfo, files: Files) {
  let isHeld = true;
  await page.route('**/api/files/*', (route) =>
    isHeld && route.request().method() === 'PUT' ? new Promise(() => {}) : route.continue(),
  );
  const asked = page.waitForRequest(
    (request) => request.method() === 'PUT' && request.url().includes('/api/files/'),
  );
  await choose(page, info, files);
  await importNow(page).click();
  await asked;
  await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('originals');
    for await (const name of folder.keys()) await folder.removeEntry(name);
  });
  // Without `unroute`: right before a reload, it sometimes stops the reload.
  isHeld = false;
  await page.reload();
  await expect(page.getByRole('button', { name: '1 個失敗' })).toBeVisible();
}

test(
  'a photo that is imported again after its copy was lost has its preview',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const files = {
      'P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING }, left: '#0aa' }),
    };
    await loseCopy(page, info, files);
    await choose(page, info, files);
    await importNow(page).click();
    await waitUntilSafe(page);
    expect(await look(page, 'preview', [])).toMatchObject({ width: 300, height: 200 });
  },
);

test(
  'a lost copy does not matter when another device has sent the file',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    await open(page);
    const photo = await drawJpeg(page, { exif: { capturedAt: EVENING }, left: '#aa0' });
    await loseCopy(page, info, { 'P1.JPG': photo });
    await page.evaluate(
      async ({ hash, bytes }) => {
        const body = new Uint8Array(bytes);
        await fetch(`/api/files/${hash}`, { method: 'PUT', body });
      },
      { hash: sha256(photo), bytes: [...photo] },
    );
    expect(isStored()).toEqual([['P1.JPG', 1]]);
    await page.getByRole('button', { name: '1 個失敗' }).click();
    await panel(page).getByRole('button', { name: '再試一次' }).click();
    await waitUntilSafe(page);
    await expect(panel(page)).toContainText('所有照片都備份好了');
  },
);

for (const when of ['at once', 'after a reload', 'after a pause']) {
  test(
    `a RAW without a time joins the JPEG that is known already, ${when}`,
    { tag: '@parked' },
    async ({ page }, info) => {
      await logIn(page);
      await open(page);
      const jpeg = await drawJpeg(page, { exif: { capturedAt: EVENING } });
      await choose(page, info, { 'P1.JPG': jpeg });
      await importNow(page).click();
      await waitUntilSafe(page);
      if (when === 'after a pause') await pause(page);
      if (when !== 'at once') await page.reload();
      await choose(page, info, { 'P1.JPG': jpeg, 'P1.ORF': makeDng() });
      await expect(confirm(page).getByRole('heading')).toHaveText('選了 1 張');
      await importNow(page).click();
      if (when === 'after a pause') {
        await expect.poll(() => copies(page)).toHaveLength(1);
        await page.getByRole('button', { name: '暫停' }).click();
        await page.getByRole('button', { name: '繼續' }).click();
      }
      await expect.poll(() => stored().map(({ name }) => name)).toEqual(['P1.JPG', 'P1.ORF']);
      await waitUntilSafe(page);
      expect(new Set(stored().map(({ photo_id }) => photo_id)).size).toBe(1);
      await expect(photos(page)).toHaveCount(1);
    },
  );
}

test(
  'files that are added at the last moment are copied too',
  { tag: '@once' },
  async ({ page }, info) => {
    await logIn(page);
    // The answer that the lock is free again takes a while.
    await page.addInitScript(() => {
      // oxlint-disable-next-line typescript/unbound-method
      const { request } = LockManager.prototype;
      LockManager.prototype.request = async function (this: LockManager, ...all: unknown[]) {
        const result = await (request as (...all: unknown[]) => Promise<unknown>).apply(this, all);
        const options = all[1] as LockOptions;
        if (all[0] === 'anthotype-copying' && options.mode === 'shared') {
          Object.assign(window, { __isFree: true });
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
        return result;
      } as typeof request;
    });
    await open(page);
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: EVENING } }) });
    await importNow(page).click();
    await page.waitForFunction(() => '__isFree' in window);
    await choose(page, info, { 'P2.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    expect((await imports(page)).copying?.running).toBe(true);
    await waitUntilSafe(page);
    expect(isStored()).toEqual([
      ['P1.JPG', 1],
      ['P2.JPG', 1],
    ]);
  },
);

test(
  'it also says how much space is missing while it copies',
  { tag: '@parked' },
  async ({ page }, info) => {
    await logIn(page);
    // Every file takes a second.
    await page.addInitScript(() => {
      window.Worker = class extends Worker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          if (!String(url).includes('save.worker')) return;
          const post = this.postMessage.bind(this);
          this.postMessage = (message: unknown) => void setTimeout(() => post(message), 1000);
        }
      };
    });
    await open(page);
    const files: Files = {};
    for (let index = 0; index < 10; index++) {
      files[`P${index}.dng`] = makeDng({ capturedAt: `2026:12:24 18:30:0${index}` }, MB);
    }
    await choose(page, info, files);
    await importNow(page).click();
    await limitSpace(page, 120 * MB);
    await choose(page, info, { 'large.dng': makeDng({ capturedAt: LATER }, 40 * MB) });
    await expect(confirm(page).getByRole('alert')).toHaveText(/空間不夠，還差 \d+ MB/);
    await expect(importNow(page)).toBeDisabled();
    expect((await imports(page)).copying?.running).toBe(true);
  },
);
