import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeEditing, describeObstacle, NOTHING } from './edit-status.ts';
import type { ShownFile } from './files.ts';

const opened = (names: string[], state: 'loading' | 'done' = 'done') => ({
  ...{ state, photo: null },
  files: names.map(
    (name) => ({ name, kind: name.endsWith('.dng') ? 'raw' : 'other' }) as ShownFile,
  ),
});

test('only a photo without a RAW cannot be edited, once all files are known', () => {
  assert.equal(describeObstacle(opened(['a.jpg'])), '只有 JPG 的照片還不能修');
  assert.equal(describeObstacle(opened(['a.jpg', 'b.jpg'])), '只有 JPG 的照片還不能修');
  assert.equal(describeObstacle(opened(['a.jpg', 'a.dng'])), null);
  assert.equal(describeObstacle(opened(['a.jpg'], 'loading')), null);
  assert.equal(describeObstacle(undefined), null);
});

test('the download says how much of it is here', () => {
  const download = { ...NOTHING, step: 'downloading', done: 5_040_000, all: 48_600_000 } as const;
  assert.equal(describeEditing(download), '下載原檔 5.0 / 48.6 MB');
  assert.equal(describeEditing(NOTHING), null);
});
