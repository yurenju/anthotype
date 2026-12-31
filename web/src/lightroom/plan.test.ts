import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LightroomState } from '../../../shared/lightroom.ts';
import { makePlan, toCandidates } from './plan.ts';
import type { CatalogPhoto } from './read-catalog.ts';

const EVENING = Date.UTC(2026, 11, 24, 18, 30, 5);

const photo = (path: string, more: Partial<CatalogPhoto> = {}): CatalogPhoto => ({
  ...{ id: path, root: 1, path, hash: null, size: 10, flag: 0, stars: 0 },
  ...{ takenAt: EVENING, isPreview: false },
  ...more,
});
type Known = CatalogPhoto & {
  state?: LightroomState;
  isMarked?: boolean;
  isLost?: boolean;
  refusal?: 'merged' | 'raw';
};
/** Every file is where the catalog says, unless it is `lost`. */
function make(photos: readonly Known[]) {
  const checked = photos.map(({ state = 'new', isMarked = false }) => ({ state, isMarked }));
  const candidates = toCandidates(photos, checked).map((candidate) => {
    const { isLost = false, refusal = null } = candidate.photo as Known;
    return { ...candidate, found: isLost ? null : candidate.photo.path, refusal };
  });
  return makePlan(candidates, { deleted: 2, unsynced: 1 });
}
function plan(photos: readonly Known[]) {
  const { uploads, marks, ...rest } = make(photos);
  const paths = (items: { path: string }[]) => items.map(({ path }) => path);
  return { uploads: paths(uploads), marks: paths(marks), ...rest };
}

test('new photos come over, and the others are counted by their reason', () => {
  assert.deepEqual(
    plan([
      photo('a.jpg'),
      photo('b.nef', { isPreview: true }),
      { ...photo('c.dng'), refusal: 'merged' },
      { ...photo('c2.dng'), refusal: 'raw' },
      photo('d.mp4'),
      photo('e.psd'),
      { ...photo('f.jpg'), isLost: true },
      { ...photo('g.jpg'), state: 'stored', isMarked: true },
      { ...photo('h.jpg'), state: 'removed' },
    ]),
    {
      uploads: ['a.jpg'],
      marks: [],
      here: 1,
      removed: 1,
      leftOut: { preview: 1, merged: 1, raw: 1, format: 2, missing: 1 },
      deleted: 2,
      unsynced: 1,
    },
  );
});

test('a photo in the library only gets its marks, once', () => {
  const { uploads, marks, here } = plan([
    { ...photo('a.jpg', { stars: 1 }), state: 'stored' },
    { ...photo('b.jpg', { stars: 1 }), state: 'stored', isMarked: true },
    // Lightroom has nothing to say about it.
    { ...photo('d.jpg'), state: 'stored' },
    // The original of another device, whose file is not here.
    { ...photo('c.jpg', { flag: -1 }), state: 'waiting', isLost: true },
  ]);
  assert.deepEqual({ uploads, marks, here }, { uploads: [], marks: ['a.jpg', 'c.jpg'], here: 3 });
});

test('an original that never arrived is sent again, also when its marks have', () => {
  const { uploads, removed } = plan([{ ...photo('a.jpg'), state: 'waiting', isMarked: true }]);
  assert.deepEqual([uploads, removed], [['a.jpg'], 0]);
});

test('the other file of a deleted photo does not bring it back', () => {
  const deleted = { ...photo('x/IMG_1.JPG'), state: 'removed' as const };
  const partner = photo('y/IMG_1.CR3');
  const later = photo('z/IMG_1.CR3', { takenAt: EVENING + 5000 });
  assert.deepEqual(plan([deleted, partner, later]).uploads, ['z/IMG_1.CR3']);
  // Someone has imported it again in the meantime.
  const back = { ...photo('w/IMG_1.TIF'), state: 'stored' as const };
  assert.deepEqual(plan([deleted, partner, back]).uploads, ['y/IMG_1.CR3']);
});

test('neither does it when the deleted one waits for its original in the trash', () => {
  const deleted = { ...photo('IMG_1.JPG'), state: 'waiting-in-trash' as const };
  const { uploads, removed } = plan([deleted, photo('IMG_1.CR3')]);
  assert.deepEqual([uploads, removed], [[], 2]);
});

test('the newest photo comes first, and the files of a photo stay together', () => {
  const photos = [
    photo('old.jpg', { takenAt: EVENING - 1000 }),
    photo('IMG_2.CR3', { takenAt: EVENING + 9400 }),
    photo('other.jpg'),
    photo('no-time.jpg', { takenAt: null }),
    photo('IMG_2.JPG', { takenAt: EVENING + 9000 }),
  ];
  assert.deepEqual(plan(photos).uploads, [
    'IMG_2.JPG',
    'IMG_2.CR3',
    'other.jpg',
    'old.jpg',
    'no-time.jpg',
  ]);
});

test('each file remembers the others of its photo, also those that are here already', () => {
  const jpeg = { ...photo('IMG_1.JPG', { hash: 'a'.repeat(64) }), state: 'stored' as const };
  const { uploads } = make([photo('IMG_1.CR3'), jpeg, photo('IMG_2.JPG')]);
  assert.deepEqual(
    uploads.map(({ path, partners }) => [path, partners]),
    [
      ['IMG_1.CR3', [{ id: 'IMG_1.JPG', hash: 'a'.repeat(64) }]],
      ['IMG_2.JPG', []],
    ],
  );
});

test('without a capture time, only files of one folder are one photo', () => {
  const { uploads } = make(
    ['a/IMG_1.JPG', 'b/IMG_1.CR3', 'b/IMG_1.JPG', 'b/IMG_2.JPG', 'c/IMG_1.CR3'].map((path) =>
      photo(path, { takenAt: null }),
    ),
  );
  const same = (key: 'group' | 'importId') =>
    [...Map.groupBy(uploads, (item) => item[key]).values()].map((items) =>
      items.map(({ path }) => path),
    );
  assert.deepEqual(same('group'), [
    ['a/IMG_1.JPG'],
    ['b/IMG_1.JPG', 'b/IMG_1.CR3'],
    ['b/IMG_2.JPG'],
    ['c/IMG_1.CR3'],
  ]);
  // One of the announcement for each folder.
  assert.deepEqual(same('importId'), [
    ['a/IMG_1.JPG'],
    ['b/IMG_1.JPG', 'b/IMG_1.CR3', 'b/IMG_2.JPG'],
    ['c/IMG_1.CR3'],
  ]);
});
