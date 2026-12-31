// The folders, the library and the window of the browser are made up. The
// catalog is what the worker would have read from it.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { jpegWithExif } from '../../../shared/testing/photo-files.ts';
import { cloud as login, tryApi } from '../cloud/api.ts';
import { imports } from '../import/status.ts';
import { sha256 } from '../import/testing/cloud.ts';
import { Device, EVENING } from '../import/testing/device.ts';
import { choosing, LightroomChooser, lookAtRoots } from './chooser.ts';
import type { FolderHandle } from './folders.ts';
import type { Items, Move } from './move-store.ts';
import type { Catalog, CatalogPhoto } from './read-catalog.ts';
import { FakeFolder } from './testing/folder.ts';

const CATALOG = 'My Catalog.lrcat';

let device: Device;
let chooser: LightroomChooser;
/** What someone chooses next in the window of the browser. */
let next: (FolderHandle | null)[];
let read: (signal: AbortSignal) => Promise<Result<Catalog>>;
let started: { move: Move; items: Items }[];
let canStart: Result<null>;
let back: (() => void)[];

const photo = (path: string, more: Partial<CatalogPhoto> = {}): CatalogPhoto => ({
  ...{ id: path, root: 1, path, hash: path.padEnd(64, '0'), size: 10, flag: 0, stars: 0 },
  ...{ takenAt: EVENING, isPreview: false, orientation: 1 },
  ...more,
});
const catalogOf = (photos: CatalogPhoto[], more: Partial<Catalog> = {}): Catalog => ({
  ...{ roots: [{ id: 1, path: 'D:/Pictures/' }], photos, albums: [], deleted: 0, unsynced: 0 },
  ...more,
});
const has = (catalog: Catalog) => (read = async () => ok(catalog));
const state = () => choosing.get().value;

beforeEach((t) => {
  if ('mock' in t) t.mock.method(console, 'warn', () => {});
  device = new Device();
  [next, started, back, canStart] = [[], [], [], ok(null)];
  has(catalogOf([photo('2026/a.jpg'), photo('2026/b.jpg')]));
  chooser = new LightroomChooser(
    {
      pickFolder: async () => next.shift() ?? null,
      tryReadCatalog: (_, signal) => read(signal),
      tryApi,
      begin: device.begin,
      history: {
        push: (onBack) => void back.push(onBack),
        back: () => void setImmediate(() => back.pop()?.()),
      },
    },
    async (move, items) => {
      started.push({ move, items });
      return canStart;
    },
  );
});
afterEach(() => imports.set({ choosingLightroom: false }));

const catalogFolder = (files = {}) =>
  new FakeFolder('Lightroom', { [CATALOG]: 'catalog', 'readme.txt': '', ...files });
const pictures = (...paths: string[]) =>
  new FakeFolder('Pictures', Object.fromEntries(paths.map((path) => [path, path])));

async function chooseCatalog(folder: FakeFolder = catalogFolder()): Promise<void> {
  next.push(folder);
  await chooser.open();
  await chooser.chooseCatalog();
}
async function choosePhotos(folder: FakeFolder, root = 1): Promise<void> {
  next.push(folder);
  await chooser.choosePhotos(root);
}

test('two folders later it says what would come over, and then it begins', async () => {
  await chooseCatalog();
  assert.equal(state().catalog, CATALOG);
  assert.deepEqual(state().roots, [
    { id: 1, path: 'D:/Pictures/', photos: 2, isOptional: false, found: null },
  ]);
  const folder = pictures('2026/a.jpg', '2026/b.jpg');
  await choosePhotos(folder);
  assert.equal(state().plan?.uploads.length, 2);
  // Nothing has happened yet.
  assert.equal(started.length, 0);
  await chooser.start();
  const [begun] = started;
  assert.deepEqual(begun?.move.roots, [{ id: 1, folder }]);
  assert.deepEqual([begun?.move.photos, begun?.move.bytes], [2, 20]);
  await device.settle();
  assert.equal(imports.get().choosingLightroom, false);
  // The browser is where it was before.
  assert.equal(back.length, 0);
});

test('a folder without a catalog, or with one that is open, says why', async () => {
  await chooseCatalog(new FakeFolder('Pictures', { 'a.jpg': '' }));
  assert.equal(state().problem, 'CATALOG_MISSING');
  next.push(catalogFolder({ [`${CATALOG}.lock`]: '' }));
  await chooser.chooseCatalog();
  assert.equal(state().problem, 'CATALOG_OPEN');
  // Someone has closed Lightroom.
  next.push(catalogFolder());
  await chooser.chooseCatalog();
  assert.deepEqual([state().problem, state().catalog], [null, CATALOG]);
});

test('a catalog that cannot be read says why, and another one can be chosen', async () => {
  const error = new AppError({ code: 'CATALOG_UNSUPPORTED', stage: 'catalog', message: '' });
  read = async () => failed(error);
  await chooseCatalog();
  assert.deepEqual(
    [state().problem, state().busy, state().canRetry],
    ['CATALOG_UNSUPPORTED', null, false],
  );
});

test('with several catalogs, someone says which one', async () => {
  await chooseCatalog(catalogFolder({ 'Old.lrcat': 'old' }));
  assert.deepEqual([state().catalogs, state().catalog], [[CATALOG, 'Old.lrcat'], null]);
  await chooser.readCatalog('Old.lrcat');
  assert.equal(state().catalog, 'Old.lrcat');
});

test('closing the window of the browser changes nothing', async () => {
  await chooseCatalog();
  const before = state();
  await chooser.chooseCatalog();
  await chooser.choosePhotos(1);
  assert.deepEqual(state(), before);
});

test('files that are missing are counted, and the others can come first', async () => {
  await chooseCatalog();
  await choosePhotos(pictures('2025/a.jpg'));
  assert.deepEqual([state().roots[0]?.found, state().plan], [0, null]);
  await choosePhotos(pictures('2026/b.jpg'));
  assert.deepEqual([state().roots[0]?.found, state().plan], [1, null]);
  chooser.finish();
  assert.deepEqual(state().plan?.leftOut, { missing: 1 });
  assert.deepEqual(
    state().plan?.uploads.map(({ path }) => path),
    ['2026/b.jpg'],
  );
});

test('files that nobody finds do not hide what is in the library', async () => {
  const [known, lost] = [photo('a.jpg', { stars: 3 }), photo('b.jpg')];
  has(catalogOf([known, lost]));
  device.cloud.files.set(known.hash ?? '', {
    ...{ photoId: 'photo', name: 'a.jpg', size: 1, kind: 'jpeg', capturedAt: null },
    ...{ displayable: true, importId: 'import', stored: true },
  });
  await chooseCatalog();
  await choosePhotos(pictures());
  assert.deepEqual([state().here, state().roots[0]?.found, state().plan], [1, 0, null]);
  chooser.finish();
  assert.equal(state().plan?.marks.length, 1);
});

test('photos in several places are chosen one after the other', async () => {
  const roots = [
    { id: 1, path: 'D:/Pictures/' },
    { id: 2, path: 'E:/Old/' },
    { id: 3, path: 'F:/Nothing new/' },
  ];
  const photos = [photo('a.jpg'), photo('b.jpg', { root: 2 }), photo('c.mp4', { root: 3 })];
  has(catalogOf(photos, { roots }));
  await chooseCatalog();
  assert.deepEqual(
    state().roots.map(({ id }) => id),
    [1, 2],
  );
  await choosePhotos(pictures('a.jpg'));
  assert.equal(state().plan, null);
  await choosePhotos(new FakeFolder('Old', { 'b.jpg': '' }), 2);
  assert.equal(state().plan?.uploads.length, 2);
});

test('when a disk is not there, the photos of the others can come first', async () => {
  const roots = [
    { id: 1, path: 'D:/Pictures/' },
    { id: 2, path: 'E:/Old/' },
  ];
  const photos = [
    photo('a.jpg'),
    photo('b.jpg', { root: 2 }),
    photo('c.jpg', { root: 2, takenAt: EVENING - 60_000 }),
  ];
  has(catalogOf(photos, { roots }));
  await chooseCatalog();
  // Nothing is chosen yet.
  assert.equal(lookAtRoots(state()).canFinish, false);
  await choosePhotos(pictures('a.jpg'));
  assert.deepEqual(lookAtRoots(state()), { found: 1, missing: 0, notChosen: 2, canFinish: true });
  chooser.finish();
  assert.deepEqual([state().plan?.uploads.length, state().plan?.leftOut], [1, { missing: 2 }]);
  await chooser.start();
  assert.deepEqual(
    started[0]?.move.roots.map(({ id }) => id),
    [1],
  );
  // Until the page has closed.
  await device.settle();
});

test('photos come in the order of their time, and not in that of the catalog', async () => {
  has(
    catalogOf([
      photo('old.jpg', { takenAt: EVENING - 60_000 }),
      photo('IMG_1.CR3'),
      photo('new.jpg', { takenAt: EVENING + 60_000 }),
      photo('IMG_1.JPG'),
    ]),
  );
  await chooseCatalog();
  await choosePhotos(pictures('old.jpg', 'IMG_1.CR3', 'new.jpg', 'IMG_1.JPG'));
  assert.deepEqual(
    state().plan?.uploads.map(({ path }) => path),
    ['new.jpg', 'IMG_1.JPG', 'IMG_1.CR3', 'old.jpg'],
  );
});

test('when the library has everything, no folder is needed', async () => {
  const { photos } = catalogOf([photo('a.jpg', { stars: 3 })]);
  has(catalogOf(photos));
  device.cloud.files.set(photos[0]?.hash ?? '', {
    ...{ photoId: 'photo', name: 'a.jpg', size: 1, kind: 'jpeg', capturedAt: null },
    ...{ displayable: true, importId: 'import', stored: true },
  });
  device.cloud.turned.add('a.jpg');
  await chooseCatalog();
  assert.deepEqual([state().plan?.here, state().plan?.marks.length], [1, 1]);
});

test('a library that cannot be asked is asked again, without choosing anything', async () => {
  device.cloud.isOnline = false;
  await chooseCatalog();
  assert.deepEqual([state().problem, state().canRetry, state().roots], ['OFFLINE', true, []]);
  device.cloud.isOnline = true;
  await chooser.retry();
  assert.deepEqual([state().problem, state().roots.length], [null, 1]);
});

test('an expired login only holds it up', async () => {
  device.cloud.isLoggedIn = false;
  const chosen = chooseCatalog();
  await device.settle();
  assert.equal(state().busy?.with, 'library');
  device.cloud.isLoggedIn = true;
  login.set({ state: 'logged-in', expired: false });
  await chosen;
  assert.equal(state().roots.length, 1);
});

test('going back while it reads stops it, and nothing begins', async () => {
  let isStopped = false;
  read = (signal) =>
    new Promise((resolve) => {
      signal.addEventListener('abort', () => {
        isStopped = true;
        resolve(ok(catalogOf([])));
      });
    });
  const reading = chooseCatalog();
  await device.settle();
  assert.equal(state().busy?.with, 'catalog');
  // The button of the browser.
  back.pop()?.();
  await reading;
  assert.deepEqual([isStopped, imports.get().choosingLightroom], [true, false]);
  assert.deepEqual([state().catalog, state().busy, started], [null, null, []]);
});

test('closing it twice goes back once', async () => {
  await chooser.open();
  back.unshift(() => assert.fail('it has left the page'));
  chooser.close();
  chooser.close();
  await device.settle();
  assert.equal(back.length, 1);
  back = [];
});

test('a folder that someone chooses after closing the page does not count', async () => {
  await chooser.open();
  let choose: (folder: FolderHandle) => void = () => {};
  const pick = new Promise<FolderHandle>((resolve) => (choose = resolve));
  next = { shift: () => pick } as unknown as typeof next;
  const chosen = chooser.chooseCatalog();
  chooser.close();
  await device.settle();
  choose(catalogFolder());
  await chosen;
  assert.equal(state().catalog, null);
});

test('when it cannot be written down, it does not begin', async () => {
  await chooseCatalog();
  await choosePhotos(pictures('2026/a.jpg', '2026/b.jpg'));
  canStart = failed(new AppError({ code: 'DEVICE_FULL', stage: 'store', message: '' }));
  await chooser.start();
  await device.settle();
  assert.deepEqual([state().problem, imports.get().choosingLightroom], ['DEVICE_FULL', true]);
});

test('hundreds of photos are asked about at once', async () => {
  has(catalogOf(Array.from({ length: 1200 }, (_, i) => photo(`${i}.jpg`))));
  await chooseCatalog();
  assert.equal(device.cloud.count(/lightroom\/check/), 3);
  assert.equal(state().roots[0]?.photos, 1200);
});

// -- Photos that are in the library already --

/** The library has this photo of the folder, with its flag and stars. */
function hasPhoto(
  path: string,
  content: Uint8Array<ArrayBuffer>,
  more: Partial<CatalogPhoto> = {},
) {
  const hash = sha256(content);
  device.cloud.files.set(hash, {
    ...{ photoId: `photo of ${path}`, name: path, size: content.length, kind: 'jpeg' },
    ...{ capturedAt: null, displayable: true, importId: 'import', stored: true },
  });
  device.cloud.brought.set(path, hash);
  return photo(path, { hash, size: content.length, ...more });
}
/** Nothing but a header that says how it stands. The path is only so that no two are the same. */
const jpeg = (path: string, orientation: number) =>
  jpegWithExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { orientation, model: path });

test('their files say which of them have to be turned', async () => {
  const turned = jpeg('turned.jpg', 1);
  const same = jpeg('same.jpg', 6);
  const other = jpeg('other.jpg', 1);
  has(
    catalogOf([
      hasPhoto('turned.jpg', turned, { orientation: 8 }),
      hasPhoto('same.jpg', same, { orientation: 6 }),
      hasPhoto('other.jpg', other, { orientation: 6 }),
      hasPhoto('mirrored.jpg', jpeg('mirrored.jpg', 1), { orientation: null }),
    ]),
  );
  await chooseCatalog();
  assert.deepEqual([state().roots[0]?.photos, state().roots[0]?.isOptional], [3, true]);
  const changed = new Uint8Array([...other, 0]);
  await choosePhotos(
    new FakeFolder('Pictures', { 'turned.jpg': turned, 'same.jpg': same, 'other.jpg': changed }),
  );
  const { marks, settled, notCompared } = state().plan ?? {};
  assert.deepEqual(
    marks?.map(({ path, turns }) => [path, turns]),
    [['turned.jpg', 3]],
  );
  assert.deepEqual(
    settled?.map(({ path }) => path),
    ['same.jpg'],
  );
  // It is another file by now, so what it says is not about the one in the library.
  assert.equal(notCompared, 1);
  await chooser.start();
  assert.equal(started[0]?.items.marks.length, 2);
  assert.equal(started[0]?.move.marks, 1);
  await device.settle();
});

test('when their disk is not there, everything else can come without it', async () => {
  has(
    catalogOf([hasPhoto('a.jpg', jpeg('a.jpg', 1), { orientation: 6 })], {
      albums: [{ id: 'trip-trip', name: 'Trip', photos: ['a.jpg'], cover: null }],
    }),
  );
  await chooseCatalog();
  assert.deepEqual([state().albums, lookAtRoots(state()).canFinish], [1, true]);
  chooser.finish();
  assert.deepEqual(
    state().plan?.marks.map(({ albums, turns }) => [albums, turns]),
    [[['trip-trip'], undefined]],
  );
});

test('when all of them stand right, the next import does not look again', async () => {
  const file = jpeg('a.jpg', 6);
  has(catalogOf([hasPhoto('a.jpg', file, { orientation: 6 })]));
  await chooseCatalog();
  await choosePhotos(new FakeFolder('Pictures', { 'a.jpg': file }));
  await chooser.start();
  await device.settle();
  // Nothing has begun that someone would have to hear of.
  assert.deepEqual([started, imports.get().choosingLightroom], [[], false]);
  await chooseCatalog();
  assert.deepEqual(state().roots, []);
  assert.deepEqual([state().plan?.marks, state().plan?.settled], [[], []]);
});

test('an album that someone has deleted here is not brought again', async () => {
  const albums = [{ id: 'trip-trip', name: 'Trip', photos: ['a.jpg', 'b.jpg'], cover: null }];
  const send = (body: object) =>
    fetch('/api/lightroom/albums', { method: 'POST', body: JSON.stringify(body) });
  const [a, b] = ['a.jpg', 'b.jpg'].map((path) =>
    hasPhoto(path, jpeg(path, 1), { orientation: null }),
  );
  await send({
    albums: [{ id: 'trip-trip', name: 'Trip', album: 'trip', cover: null }],
    photos: [{ id: 'a.jpg', albums: ['trip-trip'] }],
  });
  has(catalogOf([a, b] as CatalogPhoto[], { albums }));
  await chooseCatalog();
  assert.equal(state().plan?.marks.length, 1);
  const trip = device.cloud.lightroomAlbums.get('trip');
  if (trip) trip.deleted = true;
  chooser.close();
  await device.settle();
  await chooseCatalog();
  assert.deepEqual([state().plan?.marks, state().plan?.albums], [[], []]);
});
