import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LightroomState } from '../../../shared/lightroom.ts';
import { makePlan, sortNewestFirst, toCandidates } from './plan.ts';
import type { CatalogPhoto } from './read-catalog.ts';

const EVENING = Date.UTC(2026, 11, 24, 18, 30, 5);

const photo = (path: string, more: Partial<CatalogPhoto> = {}): CatalogPhoto => ({
  ...{ id: path, root: 1, path, hash: null, size: 10, flag: 0, stars: 0 },
  ...{ takenAt: EVENING, isPreview: false },
  ...more,
});
/** Every file is where the catalog says, unless it is `lost`. */
function plan(
  photos: readonly (CatalogPhoto & {
    state?: LightroomState;
    isMarked?: boolean;
    isLost?: boolean;
    isMerged?: boolean;
  })[],
) {
  const checked = photos.map(({ state = 'new', isMarked = false }) => ({ state, isMarked }));
  const candidates = toCandidates(photos, checked).map((candidate, i) => ({
    ...candidate,
    found: photos[i]?.isLost ? null : candidate.photo.path,
    isMerged: photos[i]?.isMerged ?? false,
  }));
  const { uploads, marks, ...rest } = makePlan(candidates, { deleted: 2, unsynced: 1 });
  const paths = (items: { path: string }[]) => items.map(({ path }) => path);
  return { uploads: paths(uploads), marks: paths(marks), ...rest };
}

test('new photos come over, and the others are counted by their reason', () => {
  assert.deepEqual(
    plan([
      photo('a.jpg'),
      photo('b.nef', { isPreview: true }),
      { ...photo('c.dng'), isMerged: true },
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
      leftOut: { preview: 1, merged: 1, format: 2, missing: 1 },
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

test('the newest photo comes first, and the files of a photo stay together', () => {
  const photos = [
    photo('old.jpg', { takenAt: EVENING - 1000 }),
    photo('IMG_2.CR3', { takenAt: EVENING + 9400 }),
    photo('other.jpg'),
    photo('no-time.jpg', { takenAt: null }),
    photo('IMG_2.JPG', { takenAt: EVENING + 9000 }),
  ];
  assert.deepEqual(
    sortNewestFirst(photos).map(({ path }) => path),
    ['IMG_2.JPG', 'IMG_2.CR3', 'other.jpg', 'old.jpg', 'no-time.jpg'],
  );
});
