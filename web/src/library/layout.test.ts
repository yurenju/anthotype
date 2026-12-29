import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PhotoRow } from '../../../shared/library.ts';
import { createFakeLibrary } from '../../../shared/testing/fake-library.ts';
import {
  anchorAt,
  HEADER,
  type Layout,
  layOut,
  monthsMissing,
  neighbourRow,
  partAt,
  placeRow,
  positionOf,
  rowOf,
  rowsBetween,
  type Shape,
  shapeOf,
  yearAway,
  yearsOf,
} from './layout.ts';
import { PhotoList } from './photo-list.ts';

const DAY = 24 * 60 * 60_000;
const NOON = Date.UTC(2026, 11, 24, 12);
/** Round numbers, so that the expected ones can be worked out by hand. */
const SHAPE: Shape = { width: 400, gap: 0, target: 100 };

let next = 0;
const photo = (ratio: number | null, takenAt = NOON): PhotoRow => [
  `00000000-0000-4000-8000-${(0xffffff - next++).toString(16).padStart(12, '0')}`,
  takenAt,
  ratio && ratio * 1000,
  0,
  '00000000',
  0,
];
const listOf = (...rows: PhotoRow[]) => PhotoList.empty.with(rows);

/** Rows of photos as `[top, height, widths]`. */
function photoRows(layout: Layout, list: PhotoList) {
  const rows: [number, number, number[]][] = [];
  for (let row = 0; row < layout.length; row++) {
    if (layout.kinds[row] !== 'photos') continue;
    const widths = placeRow(layout, list, row).map(({ width }) => width);
    rows.push([layout.tops[row] as number, Math.round(layout.heights[row] as number), widths]);
  }
  return rows;
}

test('fills each row and keeps the shape of the photos', () => {
  // 1.5 + 1.5 + 1.5 = 4.5 fills 400 pixels at a height of 88.9. Two would need
  // 133.3, which is further away from 100.
  const list = listOf(photo(1.5), photo(1.5), photo(1.5), photo(2), photo(1));
  const layout = layOut(list, [], SHAPE);
  assert.deepEqual(photoRows(layout, list), [
    [HEADER, 89, [133, 134, 133]],
    // 400 / 3 = 133.3 is too tall for a last row, so it does not fill the width.
    [HEADER + 89, 100, [200, 100]],
  ]);
});

test('gaps are between the photos, not at the edges', () => {
  const list = listOf(photo(1.5), photo(1.5), photo(1.5));
  const layout = layOut(list, [], { ...SHAPE, gap: 4 });
  const places = placeRow(layout, list, 1);
  // (400 - 8) / 4.5 = 87.1, so 130.67 wide.
  assert.deepEqual(places, [
    { left: 0, width: 131 },
    { left: 135, width: 130 },
    { left: 269, width: 131 },
  ]);
});

test('a photo that would make the row too low starts the next one', () => {
  // With the panorama: 400 / 6.5 = 61.5. Without: 400 / 3.5 = 114.3, closer to 100.
  const list = listOf(photo(2), photo(1.5), photo(3), photo(3));
  const layout = layOut(list, [], SHAPE);
  assert.deepEqual(photoRows(layout, list), [
    [HEADER, 114, [229, 171]],
    // Both panoramas together would be 66.7, one alone is 133.3.
    [HEADER + 114, 133, [400]],
    [HEADER + 114 + 133, 100, [300]],
  ]);
});

test('very wide and very tall photos stay large enough to see and to press', () => {
  const wide = listOf(photo(20));
  // Shown as if it were 5 wide: 400 / 5.
  assert.deepEqual(photoRows(layOut(wide, [], SHAPE), wide), [[HEADER, 80, [400]]]);
  const tall = listOf(photo(0.05));
  assert.deepEqual(photoRows(layOut(tall, [], SHAPE), tall), [[HEADER, 100, [45]]]);
});

test('a photo without a known shape gets the one of most photos', () => {
  const list = listOf(photo(null));
  assert.deepEqual(photoRows(layOut(list, [], SHAPE), list), [[HEADER, 100, [133]]]);
});

test('each day has its own rows and a header with its number of photos', () => {
  const late = Date.UTC(2026, 11, 24, 23, 59);
  const early = Date.UTC(2026, 11, 24);
  const list = listOf(photo(1, late), photo(1, early), photo(1, early - 1));
  const layout = layOut(list, [], SHAPE);
  assert.deepEqual(layout.kinds, ['day', 'photos', 'day', 'photos']);
  assert.deepEqual([...layout.firsts], [0, 0, 2, 2]);
  assert.deepEqual([...layout.counts], [2, 2, 1, 1]);
  assert.deepEqual([...layout.tops], [0, 44, 152, 196]);
  assert.equal(layout.height, 304);
});

test('an empty library has no rows', () => {
  const layout = layOut(PhotoList.empty, [], SHAPE);
  assert.equal(layout.length, 0);
  assert.equal(layout.height, 0);
  assert.deepEqual(rowsBetween(layout, 0, 1000), [0, 0]);
});

test('finds the rows on the screen', () => {
  const list = listOf(photo(1), photo(1, NOON - DAY), photo(1, NOON - 2 * DAY));
  const layout = layOut(list, [], SHAPE);
  // Rows start at 0, 44, 152, 196, 304 and 348.
  assert.deepEqual(rowsBetween(layout, 0, 44), [0, 1]);
  assert.deepEqual(rowsBetween(layout, 43, 153), [0, 3]);
  assert.deepEqual(rowsBetween(layout, 200, 300), [3, 4]);
  assert.deepEqual(rowsBetween(layout, 9000, 9999), [5, 6]);
  assert.equal(rowOf(layout, 0), 1);
  assert.equal(rowOf(layout, 2), 5);
});

test('says which photos are still missing from what the months should have', () => {
  const list = listOf(
    photo(1, Date.UTC(2026, 11, 3)),
    photo(1, Date.UTC(2026, 10, 9)),
    photo(1, Date.UTC(2026, 10, 8)),
  );
  const months: [number, number][] = [
    [202612, 1],
    [202611, 5],
    [202005, 7],
  ];
  assert.deepEqual(monthsMissing(list, months), [
    [202611, 3],
    [202005, 7],
  ]);
});

test('months that have not arrived take about the room that they are going to need', () => {
  const { photos, months } = createFakeLibrary();
  const rows = photos
    .toReversed()
    .map(({ id, takenAt, ratio }): PhotoRow => [id, takenAt, ratio, 0, '00000000', 0]);
  const everything = PhotoList.empty.with(rows);
  const start = PhotoList.empty.with(rows.slice(0, 500));
  for (const shape of [shapeOf('medium', 390, 788, false), shapeOf('medium', 1314, 764, true)]) {
    const real = layOut(everything, [], shape).height;
    const estimated = layOut(start, monthsMissing(start, months), shape).height;
    assert.ok(Math.abs(estimated / real - 1) < 0.25, `${estimated} instead of ${real}`);
  }
});

test('years are marked where they start, and years without photos are not there', () => {
  const list = listOf(
    photo(1, Date.UTC(2026, 5, 1)),
    photo(1, Date.UTC(2026, 4, 1)),
    photo(1, Date.UTC(2020, 4, 1)),
  );
  const layout = layOut(list, [[201903, 10]], SHAPE);
  const years = yearsOf(layout, list);
  assert.deepEqual(
    years.map(({ year }) => year),
    [2026, 2020, 2019],
  );
  assert.equal(years[0]?.top, 0);
  assert.equal(years[1]?.top, 304);
  assert.equal(years[2]?.top, layout.tops[6]);
});

test('arrow keys find the photo above and below', () => {
  // Three photos of 133 pixels, then one of 100 and one of 200.
  const list = listOf(photo(1.5), photo(1.5), photo(1.5), photo(1), photo(2));
  const layout = layOut(list, [], SHAPE);
  // The middle of the last photo in the first row is at 333, outside of the second row.
  assert.deepEqual(neighbourRow(layout, list, 2, 1), 4);
  assert.deepEqual(neighbourRow(layout, list, 0, 1), 3);
  assert.deepEqual(neighbourRow(layout, list, 4, -1), 1);
  assert.equal(neighbourRow(layout, list, 1, -1), null);
  assert.equal(neighbourRow(layout, list, 3, 1), null);
  // Going on at the same place, though the photo in between is elsewhere.
  assert.equal(neighbourRow(layout, list, 4, -1, 390), 2);
});

const place = (list: PhotoList, layout: Layout, y: number) => anchorAt(layout, list, y);

test('the photo at the top stays there when the size changes', () => {
  const photos = Array.from({ length: 300 }, (_, i) => photo(1.5, NOON - (i >> 3) * DAY));
  const list = listOf(...photos);
  const [small, large] = [layOut(list, [], SHAPE), layOut(list, [], { ...SHAPE, target: 250 })];
  const row = rowOf(small, 200);
  const y = (small.tops[row] as number) + 10;
  const moved = positionOf(large, list, place(list, small, y));
  assert.equal(moved, (large.tops[rowOf(large, small.firsts[row] as number)] as number) + 10);
  // At the very top, new photos may push everything down.
  assert.equal(positionOf(large, list, place(list, small, 0)), 0);
});

test('nothing moves when photos arrive above, or when the one at the top is gone', () => {
  const photos = Array.from({ length: 40 }, (_, i) => photo(1.5, NOON - i * DAY));
  const list = listOf(...photos);
  const before = layOut(list, [], SHAPE);
  const y = (before.tops[rowOf(before, 20)] as number) + 5;
  const more = list.with([photo(1, NOON + DAY)]);
  const after = layOut(more, [], SHAPE);
  assert.equal(positionOf(after, more, place(list, before, y)), y + 152);
  // Its neighbour takes its place.
  const less = list.with([[list.id(20)]]);
  const without = layOut(less, [], SHAPE);
  assert.equal(positionOf(without, less, place(list, before, y)), y);
});

test('a place among months that have not arrived stays in its month', () => {
  const start = listOf(photo(1, Date.UTC(2026, 11, 1)));
  const missing: [number, number][] = [
    [202611, 90],
    [202610, 30],
  ];
  const before = layOut(start, missing, SHAPE);
  const [top, height] = [before.tops[3] as number, before.heights[3] as number];
  const anchor = place(start, before, top + height / 3);
  // Half of November has arrived, and October is still missing.
  const november = Array.from({ length: 90 }, (_, i) =>
    photo(1, Date.UTC(2026, 10, 30) - i * 60_000),
  );
  const list = start.with(november);
  const after = layOut(list, [[202610, 30]], SHAPE);
  const october = after.kinds.lastIndexOf('month');
  const y = positionOf(after, list, anchor);
  assert.equal(y, (after.tops[october] as number) + (after.heights[october] as number) / 3);
  // Then it arrives as well: a third of the way is the eleventh photo of it.
  const all = list.with(
    Array.from({ length: 30 }, (_, i) => photo(1, Date.UTC(2026, 9, 30) - i * 60_000)),
  );
  const complete = layOut(all, [], SHAPE);
  assert.equal(positionOf(complete, all, anchor), complete.tops[rowOf(complete, 1 + 90 + 10)]);
});

test('22,000 photos fit into the height that browsers allow', () => {
  const rows = createFakeLibrary().photos.map(({ id, takenAt, ratio }): PhotoRow => [
    id,
    takenAt,
    ratio,
    0,
    '00000000',
    0,
  ]);
  const list = PhotoList.empty.with(rows);
  const start = performance.now();
  const layout = layOut(list, [], shapeOf('large', 360, 600, false));
  const ms = performance.now() - start;
  // Firefox stops at 17.8 million pixels, Chrome and Safari at 33.5 million.
  // This leaves room for five times as many photos.
  assert.ok(layout.height < 17_800_000 / 5, `${layout.height}`);
  console.log(`laid out 22,000 photos in ${ms.toFixed(1)} ms, ${layout.height} pixels high`);
});

test('huge screens get larger photos, so that never more than 200 are needed', () => {
  assert.equal(shapeOf('small', 1314, 764, true).target, 110);
  assert.equal(shapeOf('medium', 390, 788, false).target, 100);
  // 3800 × 2000 pixels with photos of 120 × 160 would be about 400.
  const { target } = shapeOf('small', 3800, 2000, true);
  assert.ok((3800 * 2000) / (target * target * 1.2) < 150);
});

test('a year away is a calendar year, or the next month with photos', () => {
  const months = [202612, 202611, 202603, 202512, 202511, 202204, 201901];
  assert.equal(yearAway(months, 202612, 1), 202512);
  // Nothing in March 2025, so the first one before that.
  assert.equal(yearAway(months, 202603, 1), 202204);
  assert.equal(yearAway(months, 201901, 1), 201901);
  assert.equal(yearAway(months, 202512, -1), 202612);
  // Nothing in April 2023, so the first one after that.
  assert.equal(yearAway(months, 202204, -1), 202511);
  assert.equal(yearAway(months, 202611, -1), 202612);
});

test('each group has one line, whatever days its photos are from', () => {
  const photos = [photo(1, NOON), photo(1, NOON - DAY), photo(1, NOON - 400 * DAY)];
  const groupOf = new Map([
    [photos[0]?.[0], 3],
    [photos[1]?.[0], 28],
    [photos[2]?.[0], 28],
  ]);
  const list = listOf(...photos).grouped((id) => groupOf.get(id) ?? 0);
  const layout = layOut(list, [], SHAPE);
  assert.deepEqual([...layout.kinds], ['day', 'photos', 'day', 'photos']);
  assert.deepEqual([...layout.counts].slice(0, 4), [2, 2, 1, 1]);
  assert.deepEqual([partAt(layout, list, 0), partAt(layout, list, 3)], [28, 3]);
  // The years would not be in order.
  assert.deepEqual(yearsOf(layout, list), []);
});

test('the place in a group stays when its last photo is gone', () => {
  const photos = Array.from({ length: 80 }, (_, i) => photo(1, NOON - i * DAY));
  // The even ones have more time. They are the first forty, in ten rows.
  const all = listOf(...photos);
  const groupOf = (id: string) => (all.indexOf(id) % 2 ? 3 : 28);
  const list = all.grouped(groupOf);
  const before = layOut(list, [], SHAPE);
  const row = rowOf(before, 36);
  const anchor = anchorAt(before, list, before.tops[row] as number);
  const without = all.with([[list.id(36)]]).grouped(groupOf);
  const after = layOut(without, [], SHAPE);
  // The next one of its group, not the next one by time.
  assert.equal(positionOf(after, without, anchor), after.tops[rowOf(after, 36)]);
  assert.equal(without.groups?.[36], 28);
});
