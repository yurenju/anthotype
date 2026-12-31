// Which photos of a catalog are wanted, read with the real SQLite.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import initSqlite from '@sqlite.org/sqlite-wasm';
import { type Catalog, readCaptureTime, tryReadCatalog } from './read-catalog.ts';
import { openCatalog, type Source, withBlocks } from './sqlite.ts';
import { albumOf, assetOf, makeCatalog, type MadeCatalog, ROOT } from './testing/catalog.ts';

const sqlite3 = await initSqlite();
const sourceOf = (bytes: Uint8Array): Source => ({
  size: bytes.length,
  read: (at, length) => bytes.subarray(at, at + length),
});
function read(made: MadeCatalog | { catalog: Uint8Array; wal: Uint8Array | null }) {
  const { catalog, wal } = 'photos' in made ? makeCatalog(made) : made;
  const database = openCatalog(sqlite3, { catalog: sourceOf(catalog), wal: wal && sourceOf(wal) });
  try {
    return tryReadCatalog(database);
  } finally {
    database.close();
  }
}
function readFine(made: MadeCatalog): Catalog {
  const result = read(made);
  if (!result.ok) throw result.error;
  return result.value;
}
const codeOf = (made: Parameters<typeof read>[0]) => {
  const result = read(made);
  return result.ok ? null : result.error.code;
};

const HASH = 'ab'.repeat(32);

test('a photo comes with its file, its marks and its time', () => {
  const { photos, roots } = readFine({
    photos: [
      {
        ...{ path: '2026/2026-12-24/DSC_1.NEF', hash: HASH.toUpperCase(), size: 25_000_000 },
        ...{ pick: 1, rating: 4, time: '2026-12-24T18:30:05.25' },
      },
    ],
  });
  assert.deepEqual(photos, [
    {
      ...{ id: assetOf(1), root: roots[0]?.id, path: '2026/2026-12-24/DSC_1.NEF' },
      ...{ hash: HASH, size: 25_000_000, flag: 1, stars: 4, isPreview: false, orientation: 1 },
      takenAt: Date.UTC(2026, 11, 24, 18, 30, 5, 250),
    },
  ]);
  assert.deepEqual(
    roots.map(({ path }) => path),
    [ROOT],
  );
});

test('missing marks are none, and numbers may have a fraction', () => {
  const { photos } = readFine({
    photos: [
      { path: 'a.jpg', pick: 0, rating: null },
      { path: 'b.jpg', pick: -1.0, rating: 3.0 },
      { path: 'c.jpg', pick: 1.0, rating: 0 },
    ],
  });
  assert.deepEqual(
    photos.map(({ flag, stars }) => [flag, stars]),
    [
      [0, 0],
      [-1, 3],
      [1, 0],
    ],
  );
});

test('only photos that are still in the cloud are wanted', () => {
  const { photos, deleted, unsynced } = readFine({
    photos: [
      { path: 'kept.jpg' },
      { path: 'deleted.jpg', asset: null },
      { path: 'never-synced.jpg', asset: null },
    ],
    deleted: ['f'.repeat(32)],
  });
  assert.deepEqual(
    photos.map(({ path }) => path),
    ['kept.jpg'],
  );
  assert.deepEqual([deleted, unsynced], [1, 1]);
});

test('a virtual copy is not another photo', () => {
  const { photos, unsynced } = readFine({
    photos: [
      { path: 'a.jpg', rating: 1 },
      { path: 'b/a.jpg', copyOf: 0, rating: 5 },
      { path: 'c/a.jpg', copyOf: 0, asset: null },
    ],
  });
  assert.deepEqual(
    photos.map(({ stars }) => stars),
    [1],
  );
  assert.equal(unsynced, 0);
});

test('a small picture instead of the original is noticed', () => {
  const { photos } = readFine({
    photos: [
      { path: 'previews/a.nef', format: 'DNG' },
      { path: 'b.DNG', format: 'DNG' },
      { path: 'c.nef', format: 'RAW' },
    ],
  });
  assert.deepEqual(
    photos.map(({ isPreview }) => isPreview),
    [true, false, false],
  );
});

test('a photo whose upload has only begun has another id until then', () => {
  const { photos } = readFine({ photos: [{ path: 'a.jpg', asset: 'pending' }] });
  assert.match(photos[0]?.id ?? '', /^[0-9a-f-]{36}$/);
});

test('files may be below several folders, and only those that are needed count', () => {
  const { photos, roots } = readFine({
    photos: [
      { path: 'a.jpg', root: 'D:/One/' },
      { path: 'b.jpg', root: 'E:/Two/' },
      { path: 'c.jpg', root: 'F:/Three/', asset: null },
    ],
  });
  assert.deepEqual(
    roots.map(({ path }) => path),
    ['D:/One/', 'E:/Two/'],
  );
  assert.deepEqual(
    photos.map(({ root }) => root),
    roots.map(({ id }) => id),
  );
});

test('changes that are only in the file next to the catalog count', () => {
  const photos = Array.from({ length: 300 }, (_, i) => ({ path: `${i}.jpg`, rating: 2 }));
  const made = makeCatalog({ photos, isInWal: true });
  const result = read(made);
  assert.equal(result.ok && result.value.photos.length, 300);
  // Without it, the catalog can still be read.
  assert.equal(codeOf({ ...made, wal: null }), 'CATALOG_UNSUPPORTED');
});

test('other catalogs are not supported, and other files cannot be read', () => {
  assert.equal(codeOf({ photos: [{ path: 'a.jpg', asset: null }] }), 'CATALOG_UNSUPPORTED');
  assert.equal(
    codeOf({ photos: [], without: ['AgLibraryImageOzAssetIds'] }),
    'CATALOG_UNSUPPORTED',
  );
  const text = new TextEncoder().encode('This is not a catalog. '.repeat(500));
  assert.equal(codeOf({ catalog: text, wal: null }), 'CATALOG_UNREADABLE');
  const { catalog } = makeCatalog({
    photos: Array.from({ length: 2000 }, (_, i) => ({ path: `${i}.jpg` })),
  });
  assert.equal(codeOf({ catalog: catalog.subarray(0, 40_000), wal: null }), 'CATALOG_UNREADABLE');
});

test('the direction is told like in EXIF, and none when it is mirrored', () => {
  const { photos } = readFine({
    photos: ['AB', 'BC', 'CD', 'DA', 'BA', null].map((orientation, i) => ({
      ...{ path: `${i}.jpg`, orientation },
    })),
  });
  assert.deepEqual(
    photos.map(({ orientation }) => orientation),
    [1, 6, 3, 8, null, null],
  );
});

test('albums come with their photos and their cover', () => {
  const { albums } = readFine({
    photos: [{ path: 'a.jpg' }, { path: 'b.jpg' }, { path: 'c.jpg' }],
    albums: [
      { name: 'Trip', photos: [0, 2], cover: 2 },
      { name: 'Walk', photos: [2, 1] },
      // A photo can be written down there as well.
      { name: 'Home', photos: [1, 0], cover: 0, isCoverPhoto: true },
    ],
  });
  assert.deepEqual(albums, [
    { id: albumOf(1), name: 'Trip', photos: [assetOf(1), assetOf(3)], cover: assetOf(3) },
    { id: albumOf(2), name: 'Walk', photos: [assetOf(2), assetOf(3)], cover: null },
    { id: albumOf(3), name: 'Home', photos: [assetOf(1), assetOf(2)], cover: assetOf(1) },
  ]);
});

test('albums without synced photos, lists of Lightroom itself and searches stay there', () => {
  const { albums } = readFine({
    photos: [{ path: 'a.jpg' }, { path: 'b.jpg', asset: null }],
    albums: [
      { name: 'Empty', photos: [] },
      { name: 'Not synced', photos: [1] },
      { name: 'Quick', photos: [0], systemOnly: 1 },
      { name: 'Search', photos: [0], kind: 'com.adobe.ag.library.smart_collection' },
      { name: 'Folder', photos: [], kind: 'com.adobe.ag.library.group' },
      { name: ' ', photos: [0] },
      { name: null, photos: [0] },
      { name: ` ${'long '.repeat(50)}`, photos: [0], systemOnly: 0.0 },
    ],
  });
  assert.deepEqual(
    albums.map(({ name }) => name),
    ['未命名的相簿', '未命名的相簿', 'long '.repeat(40).trim()],
  );
});

test('a virtual copy in an album stands for its photo', () => {
  const { albums } = readFine({
    photos: [{ path: 'a.jpg' }, { path: 'a.jpg', root: 'E:/', copyOf: 0, asset: null }],
    albums: [
      { name: 'Both', photos: [0, 1], cover: 1 },
      { name: 'Copy', photos: [1] },
    ],
  });
  assert.deepEqual(
    albums.map(({ photos, cover }) => [photos, cover]),
    [
      [[assetOf(1)], assetOf(1)],
      [[assetOf(1)], null],
    ],
  );
});

test('an album that the cloud of Lightroom does not know has an id all the same', () => {
  const made = makeCatalog({
    photos: [{ path: 'a.jpg' }],
    albums: [
      { name: 'One', photos: [0], id: 'pending' },
      { name: 'Two', photos: [0], id: null },
    ],
  });
  const ids = [read(made), read(made)].map((result) =>
    result.ok ? result.value.albums.map(({ id }) => id) : [],
  );
  assert.deepEqual(ids[0], ids[1]);
  assert.equal(new Set(ids[0]).size, 2);
  for (const id of ids[0] ?? []) assert.match(id, /^[\w-]{8,64}$/);
});

test('without the tables of the albums, only the photos come', () => {
  for (const without of [['AgLibraryCollection'], ['AgLibraryCollectionCoverImage']]) {
    const made: MadeCatalog = { photos: [{ path: 'a.jpg' }], without };
    const { photos, albums } = readFine(made);
    assert.deepEqual([photos.length, albums], [1, []]);
  }
});

test('strange capture times are no time', () => {
  assert.equal(readCaptureTime('2026-12-24T18:30:05'), Date.UTC(2026, 11, 24, 18, 30, 5));
  for (const text of [null, '', '2026', '2026-00-00T00:00:00', 12]) {
    assert.equal(readCaptureTime(text), null);
  }
});

test('blocks give the same bytes, also over their borders and at the end', () => {
  const bytes = Uint8Array.from({ length: 600_000 }, (_, i) => (i * 7) % 251);
  let reads = 0;
  const source = withBlocks({
    size: bytes.length,
    read: (at, length) => {
      reads++;
      return bytes.subarray(at, at + length);
    },
  });
  for (const [at, length] of [
    [0, 100],
    [262_100, 200],
    [100, 599_000],
    [599_990, 100],
    [700_000, 10],
  ] as const) {
    assert.deepEqual(source.read(at, length), Uint8Array.from(bytes.subarray(at, at + length)));
  }
  assert.equal(reads, 3);
});
