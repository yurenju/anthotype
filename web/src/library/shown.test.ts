// Which photos are shown, while the list, the filter and the open photo change.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Flag, PhotoRow, Stars } from '../../../shared/library.ts';
import { createFakeLibrary } from '../../../shared/testing/fake-library.ts';
import { Store } from '../store.ts';
import { PhotoList, rowFlagsOf } from './photo-list.ts';
import { type ShownSurroundings, ShownPhotos } from './shown.ts';

const NOON = Date.UTC(2026, 11, 24, 12);
const idOf = (number: number) => `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
/** The higher the number, the newer. */
const row = (number: number, flag: Flag = 0, stars: Stars = 0): PhotoRow => [
  ...([idOf(number), NOON + number * 1000, 1500, 0, 'aabbccdd'] as const),
  rowFlagsOf({ flag, stars }),
];

let library: ShownSurroundings['library'];
let address: ShownSurroundings['address'];
let albums: ShownSurroundings['albums'];
let kept: string | null;
let newIds: Map<string, string>;
let shown: ShownPhotos;

const start = () =>
  new ShownPhotos({
    ...{ library, address, albums },
    storage: { get: () => kept, set: (text) => (kept = text) },
    idOf: (id) => newIds.get(id) ?? id,
  });

beforeEach(() => {
  library = new Store<ReturnType<typeof library.get>>({
    list: PhotoList.empty.with([row(6), row(5, 1), row(4), row(3), row(2, -1), row(1)]),
    missing: [],
    isComplete: true,
    hasMarks: true,
    ...{ trash: PhotoList.empty.with([row(9, -1), row(8)]), isTrashKnown: true },
  });
  address = new Store<ReturnType<typeof address.get>>({
    ...{ photo: null, isSelecting: false, isInTrash: false },
    ...{ album: null, addingTo: null },
  });
  albums = new Store<ReturnType<typeof albums.get>>({ albums: new Map(), isComplete: true });
  kept = null;
  newIds = new Map();
  shown = start();
});

const numbers = (list = shown.state.list) =>
  Array.from({ length: list?.length ?? 0 }, (_, index) => Number(list?.id(index).slice(0, 8)));
const open = (number: number | null) =>
  address.set({ photo: number === null ? null : idOf(number) });
const change = (...rows: (PhotoRow | [string])[]) =>
  library.set({ list: library.get().list?.with(rows) ?? null });
const showUnmarked = () => shown.setFilter({ flags: [0], stars: 0 });

test('without a filter it is the list itself, with the months that are missing', () => {
  library.set({ missing: [[202611, 40]], isComplete: false });
  const { list, missing, isComplete } = shown.state;
  assert.equal(list, library.get().list);
  assert.deepEqual([missing, isComplete], [[[202611, 40]], false]);
  open(4);
  change(row(4, -1), row(7), [idOf(6)]);
  assert.deepEqual(numbers(), [7, 5, 4, 3, 2, 1]);
});

test('a filter shows only what matches, and says nothing about months that are missing', () => {
  library.set({ missing: [[202611, 40]], isComplete: false });
  showUnmarked();
  assert.deepEqual(numbers(), [6, 4, 3, 1]);
  // Nobody knows how many of the 40 match.
  assert.deepEqual([shown.state.missing, shown.state.isComplete], [[], false]);
  change(row(4, 1), row(2), row(7), row(8, 1));
  assert.deepEqual(numbers(), [7, 6, 3, 2, 1]);
  shown.setFilter({ flags: [], stars: 0 });
  assert.deepEqual(numbers(), [8, 7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual(shown.state.missing, [[202611, 40]]);
});

test('while a photo is open, marks take nothing away and add nothing', () => {
  showUnmarked();
  open(4);
  change(row(4, 1));
  assert.deepEqual(numbers(), [6, 4, 3, 1]);
  // With the marks that it has now.
  assert.equal(shown.state.list?.at(1).flag, 1);
  open(3);
  change(row(3, -1), row(5));
  assert.deepEqual(numbers(), [6, 4, 3, 1]);
  open(null);
  assert.deepEqual(numbers(), [6, 5, 1]);
});

test('while a photo is open, deleted ones go and new ones come if they match', () => {
  showUnmarked();
  open(4);
  change([idOf(3)], row(7), row(8, 1), row(0));
  assert.deepEqual(numbers(), [7, 6, 4, 1, 0]);
  // The new ones stay as well, whatever is said about them.
  change(row(7, 1), row(8));
  assert.deepEqual(numbers(), [7, 6, 4, 1, 0]);
});

test('an imported photo that gets another id keeps its place, whatever its marks are', () => {
  showUnmarked();
  open(4);
  change(row(4, 1));
  newIds.set(idOf(4), idOf(40));
  const renamed = [idOf(40), ...row(4, 1).slice(1)] as unknown as PhotoRow;
  // The list may be without it for a moment.
  change([idOf(4)]);
  assert.deepEqual(numbers(), [6, 3, 1]);
  change(renamed);
  assert.deepEqual(numbers(), [6, 40, 3, 1]);
  address.set({ photo: idOf(40) });
  assert.deepEqual(numbers(), [6, 40, 3, 1]);
});

test('the open photo always belongs to them', () => {
  showUnmarked();
  // From an address, or forward in the history.
  open(5);
  assert.deepEqual(numbers(), [6, 5, 4, 3, 1]);
  // Undo goes to another one. The one before stays, so that nothing jumps.
  open(2);
  assert.deepEqual(numbers(), [6, 5, 4, 3, 2, 1]);
  open(null);
  assert.deepEqual(numbers(), [6, 4, 3, 1]);
});

test('an address with a photo that has not arrived yet', () => {
  library.set({ list: null, isComplete: false });
  kept = '{"flags":[0],"stars":0}';
  open(2);
  shown = start();
  assert.equal(shown.state.list, null);
  library.set({ list: PhotoList.empty.with([row(6), row(5, 1)]) });
  assert.deepEqual(numbers(), [6]);
  change(row(3), row(2, -1), row(1, 1));
  assert.deepEqual(numbers(), [6, 3, 2]);
});

test('nothing is decided from a list that does not know the marks', () => {
  // As an older version of the page has saved it.
  library.set({
    list: PhotoList.empty.with([row(6), row(5), row(4), row(3), row(2), row(1)]),
    ...{ isComplete: false, hasMarks: false },
  });
  showUnmarked();
  open(6);
  assert.deepEqual(numbers(), [6, 5, 4, 3, 2, 1]);
  library.set({
    list: PhotoList.empty.with([row(6, 1), row(5, 1), row(4), row(3, 1), row(2)]),
    hasMarks: true,
  });
  assert.deepEqual(numbers(), [6, 4, 2]);
  // From now on it is decided.
  change(row(4, 1), row(1, 1));
  library.set({ isComplete: true });
  assert.deepEqual(numbers(), [6, 4, 2]);
});

test('a reload keeps the filter', () => {
  showUnmarked();
  shown = start();
  assert.deepEqual(shown.state.filter, { flags: [0], stars: 0 });
  assert.deepEqual(numbers(), [6, 4, 3, 1]);
});

test('while someone selects, it is the same as with an open photo', () => {
  showUnmarked();
  const { list } = shown.state;
  address.set({ isSelecting: true });
  // Nothing has to be drawn again.
  assert.equal(shown.state.list, list);
  change(row(4, 1), row(5), [idOf(3)], row(7), row(8, 1));
  assert.deepEqual(numbers(), [7, 6, 4, 1]);
  address.set({ isSelecting: false });
  assert.deepEqual(numbers(), [7, 6, 5, 1]);
});

test('nothing is new when nothing has changed', () => {
  showUnmarked();
  open(4);
  const { list } = shown.state;
  open(3);
  library.set({});
  assert.equal(shown.state.list, list);
});

test('after a logout there is nothing', () => {
  showUnmarked();
  open(4);
  library.set({ list: null, isComplete: false });
  assert.equal(shown.state.list, null);
});

test('22,000 photos are filtered fast enough for a press of a button', () => {
  const { photos } = createFakeLibrary();
  const list = PhotoList.empty.with(
    photos.map(({ id, takenAt, ratio, color }, index) => [
      ...([id, takenAt, ratio, color, 'aabbccdd'] as const),
      rowFlagsOf({ flag: ((index % 3) - 1) as Flag, stars: (index % 6) as Stars }),
    ]),
  );
  library.set({ list });
  const timed = (name: string, work: () => void) => {
    const start = performance.now();
    work();
    const ms = performance.now() - start;
    console.log(`22,000 photos, ${name}: ${ms.toFixed(1)} ms`);
    // It takes a few. This only fails when something is done for each pair of photos.
    assert.ok(ms < 100, `${ms}`);
  };
  timed('filtered', () => shown.setFilter({ flags: [1, 0], stars: 3 }));
  // 1 or 2 of the flags, and 3, 4 or 5 of the stars: a third.
  assert.ok(Math.abs((shown.state.list?.length ?? 0) - 7333) < 3);
  timed('flags counted', () => list.countFlags());
  timed('opened', () => address.set({ photo: shown.state.list?.id(100) ?? null }));
  const all = list.withFields(new Map([[list.id(500), { flag: -1, stars: 0 }]]));
  timed('marked while one is open', () => library.set({ list: all }));
  timed('gone back', () => address.set({ photo: null }));
});

test('in the trash, all of it is shown, and the filter is still there after that', () => {
  shown.setFilter({ flags: [1], stars: 0 });
  library.set({ missing: [[202611, 40]], isComplete: false });
  address.set({ isInTrash: true });
  assert.deepEqual(numbers(), [9, 8]);
  const { filter, missing, isComplete } = shown.state;
  assert.deepEqual([filter, missing, isComplete], [{ flags: [], stars: 0 }, [], true]);
  open(9);
  assert.deepEqual(numbers(), [9, 8]);
  library.set({ isTrashKnown: false });
  assert.equal(shown.state.isComplete, false);
  address.set({ photo: null, isInTrash: false });
  assert.deepEqual([numbers(), shown.state.filter.flags], [[5], [1]]);
});

test('a photo that comes back while someone looks belongs to the shown ones again', () => {
  shown.setFilter({ flags: [0, -1], stars: 0 });
  open(4);
  change([idOf(2)]);
  assert.deepEqual(numbers(), [6, 4, 3, 1]);
  change(row(2, 1));
  assert.deepEqual(numbers(), [6, 4, 3, 2, 1]);
});

const TRIP = 'trip';
const fillAlbum = (...photos: number[]) =>
  albums.set({ albums: new Map([[TRIP, { photos: new Set(photos.map(idOf)) }]]) });

test('an album shows its own photos, without those in the trash and with a filter of its own', () => {
  fillAlbum(1, 2, 5, 9);
  shown.setFilter({ flags: [1], stars: 0 });
  assert.deepEqual(numbers(), [5]);
  address.set({ album: TRIP });
  assert.deepEqual([numbers(), shown.state.isComplete], [[5, 2, 1], true]);
  // The same list as long as nothing changes, or the grid would be drawn again.
  const { list } = shown.state;
  library.set({ hasMarks: true });
  assert.equal(shown.state.list, list);
  showUnmarked();
  assert.deepEqual([numbers(), numbers(shown.state.all)], [[1], [5, 2, 1]]);
  // Neither the library nor the next look at the album has it.
  assert.match(kept ?? '', /1/);
  address.set({ album: null });
  assert.deepEqual(numbers(), [5]);
  address.set({ album: TRIP });
  assert.deepEqual(numbers(), [5, 2, 1]);
});

test('photos for an album are chosen from all of them, whatever the filters say', () => {
  fillAlbum(1, 2, 5);
  shown.setFilter({ flags: [1], stars: 0 });
  address.set({ album: TRIP });
  showUnmarked();
  address.set({ album: null, addingTo: TRIP, isSelecting: true });
  assert.deepEqual([numbers(), shown.state.isComplete], [[6, 5, 4, 3, 2, 1], true]);
  address.set({ album: TRIP, addingTo: null, isSelecting: false });
  // It is still open, and so is its filter.
  assert.deepEqual(numbers(), [1]);
  // Whoever goes to all photos finds them as they were.
  address.set({ album: null });
  assert.deepEqual(numbers(), [5]);
});

test('an album follows what is put into it, also while a photo is open', () => {
  fillAlbum(1, 2, 5);
  address.set({ album: TRIP });
  showUnmarked();
  open(1);
  change(row(1, 1));
  // A mark does not take away the open photo, but leaving the album does.
  assert.deepEqual(numbers(), [1]);
  fillAlbum(1, 2, 3, 5);
  assert.deepEqual(numbers(), [3, 1]);
  fillAlbum(2, 3, 5);
  assert.deepEqual(numbers(), [3]);
});

test('until all lists are there, nobody says how many photos an album has', () => {
  albums.set({ isComplete: false });
  address.set({ album: TRIP });
  // It may still come.
  assert.equal(shown.state.list, null);
  fillAlbum(1, 2);
  assert.deepEqual([numbers(), shown.state.isComplete], [[2, 1], false]);
  albums.set({ isComplete: true });
  library.set({ isComplete: false, missing: [[202611, 40]] });
  assert.deepEqual([shown.state.isComplete, shown.state.missing], [false, []]);
  // Someone has deleted it.
  albums.set({ albums: new Map() });
  assert.deepEqual(numbers(), []);
});
