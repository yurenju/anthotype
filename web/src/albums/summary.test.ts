import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PhotoRow } from '../../../shared/library.ts';
import { PhotoList } from '../library/photo-list.ts';
import type { Album } from './albums.ts';
import { chooseAlbums, countIn, named, summarize } from './summary.ts';

const idOf = (number: number) => `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
/** Photo 1 is from day 1, and so on. */
const row = (number: number): PhotoRow => [idOf(number), number * 86_400_000, 1500, 0, null, 0];
const list = PhotoList.empty.with([1, 2, 3, 4, 5, 6].map(row));
const albumOf = (id: string, ...numbers: number[]): Album => ({
  ...{ id, name: id },
  ...{ photos: new Set(numbers.map(idOf)), cover: null },
});
const mapOf = (...albums: Album[]) => new Map(albums.map((album) => [album.id, album]));

test('an album has the amount, the cover and the days of the photos that are there', () => {
  // Photo 9 is in the trash.
  const [summary] = summarize(mapOf(albumOf('trip', 2, 9, 5, 3)), list, true);
  assert.deepEqual(summary, {
    ...{ id: 'trip', name: 'trip', amount: 3, cover: list.at(1), isKnown: true },
    ...{ first: 2 * 86_400_000, last: 5 * 86_400_000 },
  });
  assert.equal(summary?.cover?.id, idOf(5));
});

test('the chosen photo stands for the album while it is there, and otherwise the newest', () => {
  const coverOf = (cover: number | null, ...numbers: number[]) => {
    const album = { ...albumOf('trip', ...numbers), cover: cover === null ? null : idOf(cover) };
    return Number(summarize(mapOf(album), list, true)[0]?.cover?.id.slice(0, 8));
  };
  assert.equal(coverOf(null, 2, 5, 3), 5);
  assert.equal(coverOf(2, 2, 5, 3), 2);
  // It was taken out, or is in the trash.
  assert.equal(coverOf(2, 5, 3), 5);
  assert.equal(coverOf(9, 9, 5, 3), 5);
  // The dates and the order still come from all of them.
  const old = { ...albumOf('old', 1, 6), cover: idOf(1) };
  const [first] = summarize(mapOf(albumOf('b', 4), old), list, true);
  assert.deepEqual([first?.id, first?.last], ['old', 6 * 86_400_000]);
});

test('the album with the newest photo comes first, and one without photos before all', () => {
  const albums = mapOf(
    albumOf('old', 1, 2),
    albumOf('new', 1, 6),
    albumOf('empty'),
    albumOf('b', 4),
  );
  const names = (isComplete: boolean, photos = list) =>
    summarize(albums, photos, isComplete).map(({ id }) => id);
  assert.deepEqual(names(true), ['empty', 'new', 'b', 'old']);
  // Its photos have not arrived yet, which does not make it a new one.
  const some = PhotoList.empty.with([6, 5, 4].map(row));
  assert.deepEqual(names(false, some), ['empty', 'new', 'b', 'old']);
  // All in the trash is as good as none.
  assert.deepEqual(names(true, some), ['empty', 'old', 'new', 'b']);
  assert.equal(summarize(albums, some, false).at(-1)?.isKnown, false);
  // Two devices show the same.
  const same = [albumOf('y', 6), albumOf('x', 6), albumOf('z', 6)];
  const sorted = (albums: Album[]) => summarize(mapOf(...albums), list, true).map(({ id }) => id);
  assert.deepEqual(sorted(same), sorted(same.toReversed()));
});

test('says how many of the chosen photos an album has', () => {
  const album = albumOf('trip', 1, 2, 3);
  assert.equal(countIn(album, [1, 2].map(idOf)), 2);
  assert.equal(countIn(album, [2, 4].map(idOf)), 1);
  assert.equal(countIn(album, []), 0);
});

test('first the albums that have the photos, then the last used ones, then the others', () => {
  const albums = mapOf(
    albumOf('some', 6, 1),
    albumOf('all', 1, 2),
    albumOf('used', 3),
    albumOf('newest', 6),
    albumOf('also-used', 5),
    albumOf('oldest', 1 + 2),
  );
  const chosen = [1, 2].map(idOf);
  const choices = chooseAlbums(albums, list, true, chosen, ['used', 'gone', 'also-used', 'some']);
  assert.deepEqual(
    choices.map(({ id, isIn, chosen }) => [id, isIn, chosen]),
    [
      ['all', true, 2],
      ['some', false, 1],
      ['used', false, 0],
      ['also-used', false, 0],
      ['newest', false, 0],
      ['oldest', false, 0],
    ],
  );
});

test('finds a part of the name, whatever its case or width', () => {
  const all = ['2026 花蓮賞楓', 'Okinawa 2019', 'IKEA'].map((name) => ({ name }));
  const find = (text: string) => named(all, text).map(({ name }) => name);
  assert.deepEqual(find('花蓮'), ['2026 花蓮賞楓']);
  assert.deepEqual(find('oKi'), ['Okinawa 2019']);
  assert.deepEqual(find(' ２０ '), ['2026 花蓮賞楓', 'Okinawa 2019']);
  assert.deepEqual(find('台東'), []);
  assert.deepEqual(find('  '), ['2026 花蓮賞楓', 'Okinawa 2019', 'IKEA']);
});
