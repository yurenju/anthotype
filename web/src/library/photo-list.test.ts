import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PhotoRow } from '../../../shared/library.ts';
import { createFakeLibrary } from '../../../shared/testing/fake-library.ts';
import { PhotoList } from './photo-list.ts';

const id = (end: string) => `0f8e5a1c-1234-4abc-9def-${end.padStart(12, '0')}`;
const NOON = Date.UTC(2026, 11, 24, 12);
const row = (end: string, takenAt: number, flags = 0): PhotoRow => [
  id(end),
  takenAt,
  1500,
  0x112233,
  '0a1b2c3d',
  flags,
];

const idsOf = (list: PhotoList) => Array.from({ length: list.length }, (_, i) => list.id(i));

test('keeps everything the server has sent about a photo', () => {
  const list = PhotoList.empty.with([
    // Edited, kept and three stars.
    row('1', NOON, 4 + 8 + 3 * 32),
    // Waiting, nothing to look at, and rejected.
    [id('2'), NOON - 1, null, null, null, 3 + 16, 'IMG_0001.HEIC'],
  ]);
  assert.deepEqual(list.at(0), {
    id: id('1'),
    takenAt: NOON,
    ratio: 1.5,
    color: 0x112233,
    thumbnail: '0a1b2c3d',
    backedUp: true,
    displayable: true,
    edited: true,
    flag: 1,
    stars: 3,
    name: null,
  });
  assert.deepEqual(list.at(1), {
    id: id('2'),
    takenAt: NOON - 1,
    ratio: null,
    color: null,
    thumbnail: null,
    backedUp: false,
    displayable: false,
    edited: false,
    flag: -1,
    stars: 0,
    name: 'IMG_0001.HEIC',
  });
});

test('a photo moves to another list as it is', () => {
  const rows: PhotoRow[] = [
    row('1', NOON, 4 + 8 + 3 * 32),
    [id('2'), NOON - 1, null, null, null, 3 + 16, 'IMG_0001.HEIC'],
  ];
  const list = PhotoList.empty.with(rows);
  assert.deepEqual([list.row(0), list.row(1)], rows);
});

test('after a photo comes the next one, or the one before the last', () => {
  const list = PhotoList.empty.with([row('3', NOON + 2), row('2', NOON + 1), row('1', NOON)]);
  assert.deepEqual(
    ['3', '2', '1'].map((end) => list.neighborOf(id(end))),
    [id('2'), id('1'), id('2')],
  );
  assert.equal(list.neighborOf(id('9')), null);
  assert.equal(PhotoList.empty.with([row('1', NOON)]).neighborOf(id('1')), null);
});

test('has the newest first, and the id decides between equal times', () => {
  const list = PhotoList.empty.with([
    row('5', NOON - 1000),
    row('1', NOON),
    row('f', NOON),
    row('a', NOON),
  ]);
  assert.deepEqual(idsOf(list), [id('f'), id('a'), id('1'), id('5')]);
});

test('changes add, move, replace and remove photos', () => {
  const list = PhotoList.empty.with([
    row('1', NOON),
    row('2', NOON - 1000),
    row('3', NOON - 2000),
    row('4', NOON - 3000),
  ]);
  const changed = list.with([
    [id('2')],
    row('3', NOON + 1000),
    row('4', NOON - 3000, 1),
    row('6', NOON - 500),
    // Never seen before, so there is nothing to remove.
    [id('9')],
  ]);
  assert.deepEqual(idsOf(changed), [id('3'), id('1'), id('6'), id('4')]);
  assert.equal(changed.at(3).backedUp, false);
  // The old one stays as it was, because the screen may still use it.
  assert.equal(list.length, 4);
  assert.equal(list.at(3).backedUp, true);
});

test('the last of several rows for one photo counts', () => {
  const list = PhotoList.empty.with([row('1', NOON), row('1', NOON - 5), [id('1')], row('1', 7)]);
  assert.deepEqual(idsOf(list), [id('1')]);
  assert.equal(list.at(0).takenAt, 7);
});

test('finds a photo by its id', () => {
  const list = PhotoList.empty.with([row('1', NOON), row('2', NOON - 1000)]);
  assert.equal(list.indexOf(id('2')), 1);
  assert.equal(list.indexOf(id('3')), -1);
  assert.equal(list.indexOf('nonsense'), -1);
});

test('knows which photos are not backed up', () => {
  const list = PhotoList.empty.with([row('1', 30, 1), row('2', 20), row('3', 10, 3)]);
  assert.equal(
    list.countWaiting(() => false),
    2,
  );
  // What this device takes care of does not count, whether it waits or not.
  const mine = new Set([id('2'), id('3')]);
  assert.equal(
    list.countWaiting((id) => mine.has(id)),
    1,
  );
  const marked = list.withWaiting([1]);
  assert.equal(marked.at(1).backedUp, false);
  assert.equal(list.at(1).backedUp, true);
});

test('marks lie over what the server has sent, one field at a time', () => {
  const list = PhotoList.empty.with([
    row('1', 30, 8 + 2 * 32),
    row('2', 20, 16),
    row('3', 10, 5 * 32),
  ]);
  const marked = list.withFields(
    new Map([
      [id('1'), { stars: 5 }],
      [id('3'), { flag: -1, stars: 0 }],
      // Not in the list, and not even an id.
      [id('9'), { stars: 1 }],
      ['nonsense', { stars: 1 }],
    ]),
  );
  const marksOf = (of: PhotoList) => [0, 1, 2].map((i) => [of.at(i).flag, of.at(i).stars]);
  assert.deepEqual(marksOf(marked), [
    [1, 5],
    [-1, 0],
    [-1, 0],
  ]);
  assert.deepEqual(marksOf(list), [
    [1, 2],
    [-1, 0],
    [0, 5],
  ]);
  // The other photos keep theirs when something new arrives.
  assert.deepEqual(marksOf(marked.with([row('2', 20, 8)])), [
    [1, 5],
    [1, 0],
    [-1, 0],
  ]);
});

test('ignores what a newer server says in addition', () => {
  const list = PhotoList.empty.with([row('1', 30, 8 + 4 * 32 + 256 + 512)]);
  const { flag, stars, backedUp, edited } = list.at(0);
  assert.deepEqual([flag, stars, backedUp, edited], [1, 4, true, false]);
});

test('a list from before the marks can be shown, and says that it lacks them', () => {
  const saved = PhotoList.empty.with([row('1', 30, 8)]).save();
  assert.equal(PhotoList.hasAllFields(saved), true);
  const { marks: _, ...old } = saved;
  assert.equal(PhotoList.hasAllFields(old), false);
  const { flag, stars, takenAt } = PhotoList.restore(old).at(0);
  assert.deepEqual([flag, stars, takenAt], [0, 0, 30]);
});

test('picks some of the photos, with everything about them', () => {
  const list = PhotoList.empty.with([
    row('1', 30, 8),
    [id('2'), 20, null, null, null, 3 + 16, 'IMG_0001.HEIC'],
    row('3', 10, 5 * 32),
  ]);
  const picked = list.pick(list.maskOf(({ flag, stars }) => flag < 0 || stars > 4));
  assert.deepEqual(idsOf(picked), [id('2'), id('3')]);
  assert.deepEqual([picked.at(0), picked.at(1)], [list.at(1), list.at(2)]);
  assert.deepEqual(list.countFlags(), { 1: 1, 0: 1, [-1]: 1 });
});

test('finds where its photos were in another list', () => {
  // The first part of the first two is the same.
  const twin = `${id('1').slice(0, 8)}-9999-4abc-9def-000000000001`;
  const before = PhotoList.empty.with([
    row('1', 30),
    [twin, 25, null, null, null, 0],
    row('2', 20),
  ]);
  const now = before.with([[id('2')], row('3', 40), row('1', 5)]);
  assert.deepEqual(idsOf(now), [id('3'), twin, id('1')]);
  assert.deepEqual([...now.placesIn(before)], [-1, 1, 0]);
});

test('a photo that is not there leads to the one that followed it, or the last', () => {
  const list = PhotoList.empty.with([row('1', 30), row('2', 20), row('3', 10)]);
  assert.equal(list.closestTo(id('3'), 99), 2);
  assert.equal(list.closestTo(id('9'), 25), 1);
  assert.equal(list.closestTo(id('9'), 5), 2);
  assert.equal(PhotoList.empty.closestTo(id('9'), 5), -1);
  // Photos of a burst have the same time, and the higher ids come first.
  const burst = PhotoList.empty.with([row('5', 20), row('4', 20), row('2', 20), row('1', 20)]);
  assert.equal(burst.closestTo(id('3'), 20), 2);
  assert.equal(burst.closestTo(id('0'), 20), 3);
});

test('finds the place of a time', () => {
  const list = PhotoList.empty.with([row('1', 30), row('2', 20), row('3', 10)]);
  assert.equal(list.firstAtOrBefore(31), 0);
  assert.equal(list.firstAtOrBefore(20), 1);
  assert.equal(list.firstAtOrBefore(15), 2);
  assert.equal(list.firstAtOrBefore(5), 3);
});

test('a library of 22,000 photos takes less than a megabyte and comes back the same', () => {
  const { photos } = createFakeLibrary();
  const rows = photos.map(({ id, takenAt, ratio, color, thumbnail, name }): PhotoRow =>
    thumbnail
      ? [id, takenAt, ratio, color, thumbnail, 0]
      : [id, takenAt, ratio, color, thumbnail, 2, name],
  );
  // In batches, the way they arrive.
  let list = PhotoList.empty;
  const newestFirst = rows.toReversed();
  for (let start = 0; start < rows.length; start += 2500) {
    list = list.with(newestFirst.slice(start, start + 2500));
  }
  const saved = structuredClone(list.save());
  const bytes = Object.values(saved)
    .filter((column) => ArrayBuffer.isView(column))
    .reduce((sum, { byteLength }) => sum + byteLength, 0);
  assert.ok(bytes < 1_000_000, `${bytes} bytes`);
  const restored = PhotoList.restore(saved);
  assert.equal(restored.length, 22_000);
  const expected = rows.toSorted((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
  assert.deepEqual(
    idsOf(restored),
    expected.map(([id]) => id),
  );
  assert.equal(restored.at(12_345).takenAt, expected[12_345]?.[1]);
});

test('groups come before the time, and a place is one within its group', () => {
  const list = PhotoList.empty.with([
    row('1', NOON),
    row('2', NOON - 1),
    row('3', NOON - 2, 4),
    row('4', NOON - 3),
  ]);
  const groups = new Map([
    [id('1'), 3],
    [id('2'), 28],
    [id('3'), 3],
    [id('4'), 28],
  ]);
  const grouped = list.grouped((photo) => groups.get(photo) ?? 0);
  assert.deepEqual(idsOf(grouped), ['2', '4', '1', '3'].map(id));
  assert.deepEqual([...(grouped.groups ?? [])], [28, 28, 3, 3]);
  // All about a photo moves with it.
  assert.deepEqual(grouped.at(3), list.at(2));
  assert.equal(grouped.indexOf(id('3')), 3);

  assert.equal(grouped.firstAtOrBefore(NOON - 2, 28), 1);
  assert.equal(grouped.firstAtOrBefore(NOON - 1, 3), 3);
  // Nothing has 10 days left. It would be between the others.
  assert.equal(grouped.firstAtOrBefore(NOON, 10), 2);
  // The one after a photo that is gone.
  assert.equal(grouped.closestTo(id('9'), NOON - 2, 28), 1);
  assert.equal(grouped.closestTo(id('9'), NOON - 9, 3), 3);
  assert.equal(list.groups, null);
});
