import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LightroomState } from '../../../shared/lightroom.ts';
import { makePlan, toCandidates } from './plan.ts';
import type { CatalogAlbum, CatalogPhoto } from './read-catalog.ts';
import type { Turns } from './turn.ts';

const EVENING = Date.UTC(2026, 11, 24, 18, 30, 5);

const photo = (path: string, more: Partial<CatalogPhoto> = {}): CatalogPhoto => ({
  ...{ id: path, root: 1, path, hash: null, size: 10, flag: 0, stars: 0 },
  ...{ takenAt: EVENING, isPreview: false, orientation: 1 },
  ...more,
});
type Known = CatalogPhoto & {
  state?: LightroomState;
  isMarked?: boolean;
  isLost?: boolean;
  refusal?: 'merged' | 'raw';
  /** What the library says about the rest. */
  more?: { hasAlbums?: boolean; isTurned?: boolean };
  turns?: Turns;
};
/** Every file is where the catalog says, unless it is `lost`. */
function make(photos: readonly Known[], albums: CatalogAlbum[] = [], deletedAlbums: string[] = []) {
  const checked = photos.map(({ state = 'new', isMarked = false, more = {} }) => ({
    ...{ state, isMarked, ...more },
    file: state === 'new' ? null : { hash: 'f'.repeat(64), size: 11, photo: 'photo' },
  }));
  const candidates = toCandidates(photos, checked, albums, new Set(deletedAlbums)).map(
    (candidate) => {
      const { isLost = false, refusal = null, turns = null } = candidate.photo as Known;
      return { ...candidate, found: isLost ? null : candidate.photo.path, refusal, turns };
    },
  );
  return makePlan(candidates, { deleted: 2, unsynced: 1, albums });
}
function plan(photos: readonly Known[]) {
  const { uploads, marks, settled: _, albums: __, notCompared: ___, ...rest } = make(photos);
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

const NOTHING_YET = { hasAlbums: false, isTurned: false };
const album = (id: string, photos: string[], more: Partial<CatalogAlbum> = {}): CatalogAlbum => ({
  ...{ id, name: id, photos, cover: null },
  ...more,
});

test('a new photo brings its albums, and how Lightroom shows it', () => {
  const { uploads, albums } = make(
    [
      { ...photo('a.jpg', { orientation: 6 }), more: NOTHING_YET },
      { ...photo('b.jpg', { orientation: null }), more: NOTHING_YET },
      { ...photo('c.mp4'), more: NOTHING_YET },
    ],
    [
      album('Trip', ['a.jpg', 'c.mp4'], { cover: 'c.mp4' }),
      album('Walk', ['a.jpg', 'b.jpg']),
      // Nothing of it can come.
      album('Videos', ['c.mp4']),
      album('Deleted here', ['b.jpg']),
    ],
    ['Deleted here'],
  );
  assert.deepEqual(
    uploads.map(({ path, albums, orientation }) => [path, albums, orientation]),
    [
      ['a.jpg', ['Trip', 'Walk'], 6],
      ['b.jpg', ['Walk'], undefined],
    ],
  );
  assert.deepEqual(
    albums.map(({ id, cover }) => [id, cover]),
    [
      ['Trip', 'c.mp4'],
      ['Walk', null],
    ],
  );
});

test('a photo in the library gets what it does not have yet, whichever that is', () => {
  const here = { state: 'stored', isMarked: true } as const;
  const { marks, settled, notCompared } = make(
    [
      { ...photo('albums.jpg'), ...here, more: NOTHING_YET, turns: 0 },
      { ...photo('turned.jpg'), ...here, more: NOTHING_YET, turns: 3 },
      { ...photo('same.jpg'), ...here, more: NOTHING_YET, turns: 0 },
      { ...photo('lost.jpg'), ...here, more: NOTHING_YET, isLost: true },
      { ...photo('all.jpg'), ...here, more: { hasAlbums: true, isTurned: true } },
      { ...photo('marks.jpg', { stars: 1 }), ...here, isMarked: false, more: NOTHING_YET },
      // Its original may never come, and then the album would be empty.
      { ...photo('waits.jpg'), state: 'waiting', isMarked: true, isLost: true, more: NOTHING_YET },
    ],
    [album('Trip', ['albums.jpg', 'all.jpg', 'waits.jpg'])],
  );
  assert.deepEqual(
    marks.map(({ path, albums, turns, hash, size }) => [path, albums, turns, hash?.[0], size]),
    [
      ['albums.jpg', ['Trip'], 0, 'f', 11],
      ['turned.jpg', undefined, 3, 'f', 11],
      ['marks.jpg', undefined, undefined, 'f', 11],
    ],
  );
  assert.deepEqual(
    settled.map(({ path }) => path),
    ['same.jpg'],
  );
  assert.equal(notCompared, 2);
});

test('a cloud that knows nothing of albums and directions gets neither', () => {
  const { uploads, marks } = make(
    [photo('a.jpg'), { ...photo('b.jpg', { stars: 2 }), state: 'stored' }],
    [album('Trip', ['a.jpg', 'b.jpg'])],
  );
  for (const item of [...uploads, ...marks]) {
    assert.deepEqual(
      [item.albums, item.orientation, item.turns],
      [undefined, undefined, undefined],
    );
  }
  assert.equal(marks.length, 1);
});
