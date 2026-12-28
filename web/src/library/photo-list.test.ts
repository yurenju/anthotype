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
    row('1', NOON, 4),
    [id('2'), NOON - 1, null, null, null, 3, 'IMG_0001.HEIC'],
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
    name: 'IMG_0001.HEIC',
  });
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
