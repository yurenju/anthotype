import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanAlbumName } from '../../../shared/albums.ts';
import { describePeriod, nameFor, shorten } from './names.ts';

const at = (...date: [number, number, number]) => Date.UTC(date[0], date[1] - 1, date[2], 23, 59);

test('a new album is called after the days of its photos', () => {
  const cases = [
    [at(2026, 10, 19), at(2026, 10, 19), '2026 年 10 月 19 日'],
    [at(2026, 10, 19), at(2026, 10, 23), '2026 年 10 月 19 到 23 日'],
    [at(2026, 9, 28), at(2026, 10, 3), '2026 年 9 月 28 日到 10 月 3 日'],
    // The same month of another year.
    [at(2025, 10, 30), at(2026, 10, 2), '2025 年 10 月 30 日到 2026 年 10 月 2 日'],
  ] as const;
  for (const [first, last, name] of cases) assert.equal(nameFor(first, last), name);
});

test('an album says its month, or its years when there are several', () => {
  assert.equal(describePeriod(at(2026, 10, 19), at(2026, 10, 23)), '2026 年 10 月');
  // Where it stands in the list is the month of the newest photo.
  assert.equal(describePeriod(at(2026, 3, 1), at(2026, 10, 23)), '2026 年 10 月');
  assert.equal(describePeriod(at(2011, 3, 1), at(2026, 10, 23)), '2011 到 2026 年');
});

test('a long name is cut in a hint, and never through a character', () => {
  assert.equal(shorten('一二三四五六七八九十一二'), '一二三四五六七八九十一二');
  assert.equal(shorten('一二三四五六七八九十一二三'), '一二三四五六七八九十一…');
  assert.equal(shorten('👨‍👩‍👧'.repeat(13)), `${'👨‍👩‍👧'.repeat(11)}…`);
});

test('a name has no space around it, is not empty and has an end', () => {
  assert.equal(cleanAlbumName('  花蓮 週末\n'), '花蓮 週末');
  assert.equal(cleanAlbumName(' \t　'), null);
  assert.equal(cleanAlbumName('花'.repeat(201)), '花'.repeat(200));
});
