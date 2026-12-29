import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok } from '../../../shared/result.ts';
import type { DevicePhoto } from '../device/records.ts';
import type { ChosenPhoto } from '../import/chosen.ts';
import { type EarlierSurroundings, findEarlier, importEarlier } from './earlier.ts';

const TIME = Date.UTC(2026, 11, 24);
const files = new Map([
  ['file-a', new File(['aaaa'], 'file-a')],
  ['file-b', new File(['b'], 'file-b')],
]);
const photo = (id: string, name: string, size: number): DevicePhoto => ({
  ...{ id, name, size, file: `file-${id}`, owner: '' },
  ...{ addedAt: TIME, editedAt: TIME, picturedAt: 0, ratio: null },
});

let imported: ChosenPhoto[];
let problem: ErrorCode | null;
let photos: DevicePhoto[];
const around: EarlierSurroundings = {
  records: {
    tryListPhotos: async () => ok(photos),
    tryChange: async (id, _, work) => {
      const index = photos.findIndex((photo) => photo.id === id);
      const { result, change } = work({ photo: photos[index] ?? null, history: null });
      if (change?.photo) photos[index] = change.photo;
      return ok(result);
    },
  },
  tryOpen: async (name) => {
    const file = files.get(name);
    const error = { code: 'DEVICE_FILE_MISSING', stage: 'test', message: '' } as const;
    return file ? ok(file) : failed(new AppError(error));
  },
  readMetadata: async () => ({
    ...{ capturedAt: TIME, utcOffset: null, orientation: 1, details: {}, thumbnail: null },
  }),
  importer: { start: async () => problem, import: (photos) => imported.push(...photos) },
};
beforeEach(() => {
  imported = [];
  problem = null;
  photos = [photo('a', 'IMG_1.dng', 4), photo('b', 'photo', 1), photo('c', 'gone.dng', 3)];
});

test('photos that the library does not have are offered until an import has them', () => {
  const status = { current: 1, revision: 0, isSynced: false, library: null };
  const known = {
    photos: new Map([
      ['a', { ...status, bytes: 4 }],
      ['b', { ...status, bytes: 1 }],
      // Only its steps are here, and there is nothing to import.
      ['steps', { ...status, bytes: 0 }],
      ['library', { ...status, bytes: 9 }],
    ]),
    trouble: null,
    problems: new Map<string, ErrorCode>([
      ['a', 'FILE_UNKNOWN'],
      ['b', 'FILE_UNKNOWN'],
      ['steps', 'FILE_UNKNOWN'],
      ['library', 'EDITS_TOO_NEW'],
    ]),
  };
  assert.deepEqual(findEarlier(known, new Set(), 'now'), ['a', 'b']);
  assert.deepEqual(findEarlier(known, new Set(['b']), 'now'), ['a']);
  // Nobody has asked the library yet.
  assert.deepEqual(findEarlier({ ...known, problems: new Map() }, new Set(), 'now'), []);
});

test('photos that were deleted for good are not offered, unless steps are only here', () => {
  const status = { current: 1, revision: 1, isSynced: true, library: 'now', bytes: 4 };
  const photos = new Map([
    ['erased', status],
    // It has seen them all, but in a database that is gone.
    ['restored', { ...status, library: 'before' }],
    ['unsynced', { ...status, isSynced: false }],
  ]);
  const problems = new Map([...photos.keys()].map((id) => [id, 'FILE_UNKNOWN' as ErrorCode]));
  const known = { photos, problems, trouble: null };
  assert.deepEqual(findEarlier(known, new Set(), 'now'), ['restored', 'unsynced']);
});

test('one press imports them with their names', async () => {
  assert.deepEqual(await importEarlier(['a', 'b', 'c'], around), { unreadable: 1 });
  // The one that is gone is not offered again.
  assert.deepEqual(
    photos.map(({ file }) => file),
    ['file-a', 'file-b', ''],
  );
  const chosen = imported.flatMap(({ files }) => files);
  assert.deepEqual(chosen.map(({ name }) => name).toSorted(), ['IMG_1.dng', 'photo']);
  // The second one has no extension, but it was edited, so it is a RAW.
  assert.deepEqual(
    chosen.map(({ kind, displayable, known }) => [kind, displayable, known]),
    [
      ['raw', true, false],
      ['raw', true, false],
    ],
  );
  const [first] = chosen.filter(({ name }) => name === 'IMG_1.dng');
  assert.equal(await first?.file.text(), 'aaaa');
  assert.equal(first?.file.lastModified, TIME);
  assert.equal(first?.metadata?.capturedAt, TIME);
});

test('an image is not imported as a RAW', async () => {
  photos = [
    { ...photo('a', 'IMG_1.heic', 4), kind: 'image' },
    { ...photo('b', 'photo', 1), kind: 'image' },
  ];
  await importEarlier(['a', 'b'], around);
  const kinds = imported.flatMap(({ files }) => files).map(({ name, kind }) => `${name} ${kind}`);
  assert.deepEqual(kinds.toSorted(), ['IMG_1.heic other', 'photo jpeg']);
});

test('only what was asked for is imported', async () => {
  await importEarlier(['b'], around);
  assert.deepEqual(
    imported.flatMap(({ files }) => files).map(({ name }) => name),
    ['photo'],
  );
});

test('a file that is cut off is not imported', async () => {
  photos = [photo('a', 'IMG_1.dng', 5)];
  assert.deepEqual(await importEarlier(['a'], around), { unreadable: 1 });
  assert.deepEqual(imported, []);
});

test('when nothing can be imported, it says why', async () => {
  problem = 'DEVICE_STORAGE_FAILED';
  assert.deepEqual(await importEarlier(['a'], around), { problem });
  assert.deepEqual(imported, []);
});
