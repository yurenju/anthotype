import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PhotoFile } from '../../../shared/library.ts';
import type { QueuedFile } from '../import/queue.ts';
import { mergeFiles } from './files.ts';

const theirs = (hash: string, name: string, stored: boolean) =>
  ({ hash, name, stored, size: 1, kind: 'jpeg', details: {} }) as PhotoFile;
const mine = (hash: string, name: string, change: Partial<QueuedFile> = {}) =>
  ({
    ...{ hash, name, size: 1, kind: 'raw', details: {}, stored: false, failure: null },
    ...change,
  }) as QueuedFile;
const states = (files: ReturnType<typeof mergeFiles>) =>
  files.map(({ name, state }) => [name, state]);

test('files that only this device knows are between those of the cloud', () => {
  assert.deepEqual(
    states(mergeFiles([theirs('b', 'b.jpg', true)], [mine('c', 'c.dng'), mine('a', 'a.dng')])),
    [
      ['a.dng', 'waiting'],
      ['b.jpg', 'stored'],
      ['c.dng', 'waiting'],
    ],
  );
});

test('the same file is there once, and what is known last counts', () => {
  const failure = 'UPLOAD_CORRUPT';
  // The answer of the cloud is older than the end of the upload.
  assert.deepEqual(
    states(mergeFiles([theirs('a', 'a.jpg', false)], [mine('a', 'b.jpg', { stored: true })])),
    [['a.jpg', 'stored']],
  );
  assert.deepEqual(
    states(mergeFiles([theirs('a', 'a.jpg', false)], [mine('a', 'a.jpg', { failure })])),
    [['a.jpg', 'failed']],
  );
  // Another device has sent it.
  assert.deepEqual(
    states(mergeFiles([theirs('a', 'a.jpg', true)], [mine('a', 'a.jpg', { failure })])),
    [['a.jpg', 'stored']],
  );
  assert.deepEqual(states(mergeFiles([theirs('a', 'a.jpg', false)], [])), [['a.jpg', 'waiting']]);
});
