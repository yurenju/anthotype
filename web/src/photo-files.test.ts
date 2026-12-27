import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namePatterns, selectNew } from './photo-files.ts';

const jpg = 'PXL_20261226_010203456.RAW-01.COVER.jpg';
const dng = 'PXL_20261226_010203456.RAW-02.ORIGINAL.dng';
const single = 'PXL_20261226_020304567.jpg';
const none = new Set<string>();

test('a shot in two formats is added in the chosen one', () => {
  const paths = [jpg, dng, single];
  assert.deepEqual(selectNew(paths, none, 'dng'), [dng, single]);
  assert.deepEqual(selectNew(paths, none, 'jpg'), [jpg, single]);
  assert.deepEqual(selectNew(paths, none, 'both'), paths);
});

test('RAW files in their own folder still belong to the shot', () => {
  assert.deepEqual(selectNew(['a.JPG', 'Raw/a.dng'], none, 'dng'), ['Raw/a.dng']);
});

test('numbered scans are not two formats of one shot', () => {
  const paths = ['scan.0001.jpg', 'scan.0002.dng'];
  assert.deepEqual(selectNew(paths, none, 'dng'), paths);
});

test('known, unfinished and other files are not added', () => {
  const paths = [single, `.pending-1-${jpg}`, 'a.mp4', 'jpg', 'b.jpg'];
  assert.deepEqual(selectNew(paths, new Set([single]), 'both'), ['b.jpg']);
});

test('patterns do not reveal dates or names', () => {
  assert.deepEqual(
    namePatterns([
      ...[jpg, dng, single, 'Anna 2026.JPG', 'Anna'],
      ...[`.trashed-1798000000-${dng}`, 'PXL_20261226_010203456.mp4'],
    ]),
    {
      'PXL_#.RAW-01.COVER.jpg': 1,
      'PXL_#.RAW-02.ORIGINAL.dng': 1,
      'PXL_#.jpg': 1,
      'other.jpg': 1,
      other: 1,
      '.trashed-#-PXL_#.RAW-02.ORIGINAL.dng': 1,
      'PXL_#.mp4': 1,
    },
  );
});
