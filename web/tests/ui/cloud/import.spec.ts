// The way of a photo from a card or a phone to the cloud. Only the network is
// made to fail; the Worker, the database and the files on the device are real.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { makeHeic, makeTiff } from '../../../../shared/testing/photo-files.ts';
import { fillCloud, logIn, test, withDatabase } from '../../cloud.ts';
import { expect, openMenu, samplePath } from '../../fixtures.ts';
import { drawJpeg, type Files, makeDng, sha256, writeFiles } from '../../photos.ts';

const EVENING = '2026:12:24 18:30:05';
const LATER = '2026:12:24 19:00:00';
const MB = 1024 * 1024;

const photos = (page: Page) => page.locator('main button[data-photo]');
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

test('a JPEG gets a thumbnail and a preview that stand upright', async ({ page }, info) => {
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
});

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
  test(`a RAW looks like on the edit page before any edit, with ${backend}`, async ({
    page,
  }, info) => {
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
  });
}

test('what cannot be drawn is backed up all the same', async ({ page }, info) => {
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
  'choosing: many files, and folders only on a computer',
  { tag: '@both' },
  async ({ page, isMobile }, info) => {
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
  },
);

test(
  'new photos are there at once, and still after a reload or a logout',
  { tag: '@both' },
  async ({ page, isMobile }, info) => {
    await fillCloud({ photos: 60 });
    await logIn(page);
    await open(page);
    await page.route('**/api/files/*', (route) =>
      route.request().method() === 'PUT' ? new Promise(() => {}) : route.continue(),
    );
    await choose(page, info, { 'P1.JPG': await drawJpeg(page, { exif: { capturedAt: LATER } }) });
    await importNow(page).click();
    await expect(
      page.getByText(isMobile ? '已經存好，開始上傳' : '可以拔掉記憶卡了'),
    ).toBeVisible();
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
  },
);

test('an upload goes on after a reload with the parts that are missing', async ({ page }, info) => {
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
});

/** How much this page may keep on the device. */
async function limitSpace(page: Page, bytes: number | null) {
  const session = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  await session.send('Storage.overrideQuotaForOrigin', {
    origin,
    ...(bytes !== null && { quotaSize: bytes }),
  });
}

test('without enough space, it says how much is missing before it starts', async ({
  page,
}, info) => {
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
});

test('when the space runs out on the way, it says what is not here', async ({ page }, info) => {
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
});

test('another tab shows what waits, and goes on when the first one is closed', async ({
  page,
  context,
}, info) => {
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
});

test('only what a crash has left behind is removed', async ({ page }, info) => {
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

test('the page can be scrolled while files are read, hashed and decoded', async ({
  page,
}, info) => {
  await fillCloud({ photos: 1200 });
  await logIn(page);
  await open(page);
  const files: Files = {};
  for (let index = 0; index < 2; index++) {
    files[`P${index}.dng`] = makeDng({ capturedAt: `2026:12:24 18:30:0${index}` }, 15 * MB);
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
    while (window.__library.getState().imports.uploading?.photosDone !== 3) {
      main.scrollTop += 40;
      steps++;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return steps;
  });
  await waitUntilSafe(page);
  const tasks = await page.evaluate(() => (window as unknown as { __tasks: number[] }).__tasks);
  console.log(`${info.project.name}: ${steps} frames, long tasks: ${tasks.join(', ')} ms`);
  // Hashing and decoding here would hold it for much longer. What
  // is left on the page is drawing, which is slow without a graphics card.
  expect(Math.max(0, ...tasks)).toBeLessThan(250);
  expect(steps).toBeGreaterThan(20);
});

const panel = (page: Page) => page.getByRole('dialog', { name: '備份' });
test('a page that is closed while it copies says later what is not here', async ({
  page,
}, info) => {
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
});
