// Which photos are selected, while other devices change the library.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Flag, PhotoRow, Stars } from '../../../shared/library.ts';
import { createFakeLibrary } from '../../../shared/testing/fake-library.ts';
import { Store } from '../store.ts';
import { PhotoList, rowFlagsOf } from './photo-list.ts';
import { Selection } from './selection.ts';

const NOON = Date.UTC(2026, 11, 24, 12);
const idOf = (number: number) => `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
/** The higher the number, the newer. */
const row = (number: number, flag: Flag = 0, stars: Stars = 0): PhotoRow => [
  ...([idOf(number), NOON + number * 1000, 1500, 0, 'aabbccdd'] as const),
  rowFlagsOf({ flag, stars }),
];

let shown: Store<{ list: PhotoList | null }>;
let address: Store<{ isSelecting: boolean }>;
let isPossible: boolean;
let newIds: Map<string, string>;
let selection: Selection;
const start = () =>
  new Selection({
    ...{ shown, address },
    startSelecting: () => {
      if (isPossible) address.set({ isSelecting: true });
      return isPossible;
    },
    stopSelecting: () => address.set({ isSelecting: false }),
    idOf: (id) => newIds.get(id) ?? id,
  });
beforeEach(() => {
  shown = new Store<{ list: PhotoList | null }>({
    list: PhotoList.empty.with([row(6), row(5, 1), row(4), row(3), row(2, 1, 3), row(1)]),
  });
  address = new Store({ isSelecting: false });
  isPossible = true;
  newIds = new Map();
  selection = start();
});

const change = (...rows: (PhotoRow | [string])[]) =>
  shown.set({ list: shown.get().list?.with(rows) ?? null });
/** Null while nobody selects. */
const selected = () => selection.state.mask && selection.ids.map((id) => Number(id.slice(0, 8)));

test('starts with a photo or with none, and pressing one again takes it away', () => {
  assert.equal(selected(), null);
  selection.start();
  assert.deepEqual(selected(), []);
  selection.pick(idOf(3));
  selection.pick(idOf(5));
  assert.deepEqual([selected(), selection.state.amount], [[5, 3], 2]);
  selection.pick(idOf(3));
  assert.deepEqual(selected(), [5]);
  selection.stop();
  assert.deepEqual([selected(), address.get().isSelecting], [null, false]);
  // The one before is forgotten.
  selection.pick(idOf(1));
  assert.deepEqual(selected(), [1]);
});

test('nothing starts when the page cannot do it now', () => {
  isPossible = false;
  selection.start(idOf(1));
  assert.equal(selected(), null);
});

test('a range begins at the last photo, in both directions, and only adds', () => {
  selection.pick(idOf(5));
  selection.pick(idOf(3), true);
  assert.deepEqual(selected(), [5, 4, 3]);
  selection.pick(idOf(6), true);
  assert.deepEqual(selected(), [6, 5, 4, 3]);
  selection.pick(idOf(4));
  selection.pick(idOf(1), true);
  assert.deepEqual(selected(), [6, 5, 4, 3, 2, 1]);
});

test('a range goes on where the last photo is by now, or begins anew without it', () => {
  selection.pick(idOf(5), true);
  assert.deepEqual(selected(), [5]);
  change(row(8), row(7));
  selection.pick(idOf(7), true);
  assert.deepEqual(selected(), [7, 6, 5]);
  change([idOf(7)]);
  selection.pick(idOf(3), true);
  assert.deepEqual(selected(), [6, 5, 3]);
});

test('a day, and all of them, and the same again for none', () => {
  selection.pick(idOf(4));
  const day = [6, 5, 4].map(idOf);
  selection.pickMany(day);
  assert.deepEqual(selected(), [6, 5, 4]);
  selection.pickMany(day);
  assert.deepEqual(selected(), []);
  selection.pick(idOf(2));
  selection.pickAll();
  assert.deepEqual(selected(), [6, 5, 4, 3, 2, 1]);
  selection.pickAll();
  assert.deepEqual(selected(), []);
});

test('photos that arrive are not selected, and those that are gone do not count', () => {
  selection.start();
  selection.pickAll();
  change(row(7), row(0), [idOf(4)]);
  assert.deepEqual([selected(), selection.state.amount], [[6, 5, 3, 2, 1], 5]);
  // Not all of them anymore, so this adds the others.
  selection.pickAll();
  assert.deepEqual(selected(), [7, 6, 5, 3, 2, 1, 0]);
});

test('an imported photo that gets another id is still selected', () => {
  selection.pick(idOf(4));
  selection.pick(idOf(2));
  newIds.set(idOf(4), idOf(40));
  // The library still calls it what it was called here.
  change(row(1, 1));
  assert.deepEqual(selected(), [4, 2]);
  // The list may be without it for a moment.
  change([idOf(4)]);
  assert.deepEqual(selected(), [2]);
  change(row(40));
  assert.deepEqual(selected(), [40, 2]);
  selection.pick(idOf(40));
  change(row(41));
  assert.deepEqual(selected(), [2]);
});

test('nothing is left to select', () => {
  selection.pick(idOf(4));
  change(...[6, 5, 4, 3, 2, 1].map((number): [string] => [idOf(number)]));
  assert.deepEqual([selected(), address.get().isSelecting], [null, false]);
  // And after a logout.
  change(row(1));
  selection.start();
  shown.set({ list: null });
  assert.deepEqual([selected(), address.get().isSelecting], [null, false]);
});

test('a page that is loaded again goes on with an empty selection', () => {
  const { list } = shown.get();
  shown = new Store<{ list: PhotoList | null }>({ list: null });
  address = new Store({ isSelecting: true });
  selection = start();
  assert.equal(selected(), null);
  assert.equal(address.get().isSelecting, true);
  shown.set({ list });
  assert.deepEqual(selected(), []);
});

test('only what all of them have is common', () => {
  selection.pick(idOf(5));
  assert.deepEqual(selection.commonMarks, { flag: 1, stars: 0 });
  selection.pick(idOf(2));
  assert.deepEqual(selection.commonMarks, { flag: 1 });
  selection.pick(idOf(6));
  assert.deepEqual(selection.commonMarks, {});
  selection.stop();
  assert.deepEqual(selection.commonMarks, {});
});

test('22,000 photos are selected fast enough for a press of a button', () => {
  const { photos } = createFakeLibrary();
  const list = PhotoList.empty.with(
    photos.map(({ id, takenAt, ratio, color }) => [id, takenAt, ratio, color, 'aabbccdd', 0]),
  );
  shown.set({ list });
  const timed = (name: string, work: () => void) => {
    const start = performance.now();
    work();
    const ms = performance.now() - start;
    console.log(`22,000 photos, ${name}: ${ms.toFixed(1)} ms`);
    // It takes a few. This only fails when something is done for each pair of photos.
    assert.ok(ms < 300, `${ms}`);
  };
  selection.start();
  timed('all selected', selection.pickAll);
  timed('one more pressed', () => selection.pick(list.id(9000)));
  timed('looked at', () => assert.equal(selection.ids.length, list.length - 1));
  timed('what they have', () => selection.commonMarks);
  timed('another list', () => shown.set({ list: list.with([row(1)]) }));
  assert.equal(selection.state.amount, list.length - 1);
});
