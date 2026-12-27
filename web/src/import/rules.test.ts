import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QueuedFile } from './queue.ts';
import { afterRefusal, isFinished, nextAnnouncement, retried, sortDuplicates } from './rules.ts';

const EVENING = Date.UTC(2026, 11, 24, 18);

const file = (id: string, change: Partial<QueuedFile> = {}): QueuedFile => ({
  id,
  photo: id,
  photoId: null,
  importId: 'import',
  hash: `hash of ${id}`,
  name: `${id}.JPG`,
  size: 1,
  modifiedAt: EVENING,
  modifiedOffset: 0,
  kind: 'jpeg',
  displayable: true,
  capturedAt: EVENING,
  utcOffset: null,
  ratio: null,
  color: null,
  details: {},
  addedAt: EVENING,
  needsImages: false,
  imageTries: 0,
  imagesToSend: [],
  uploadId: null,
  refusals: 0,
  stored: false,
  duplicate: false,
  failure: null,
  ...change,
});

test('a file is only finished when its images are too', () => {
  assert.equal(isFinished(file('a', { stored: true })), true);
  assert.equal(isFinished(file('a', { stored: true, needsImages: true })), false);
  assert.equal(isFinished(file('a', { stored: true, imagesToSend: ['preview'] })), false);
  assert.equal(isFinished(file('a')), false);
});

test('counts how often everything had to be sent again', () => {
  const sent = file('a', { uploadId: 'upload', refusals: 1 });
  assert.deepEqual(afterRefusal(sent, 'UPLOAD_CORRUPT'), { uploadId: null, refusals: 2 });
  assert.deepEqual(afterRefusal(sent, 'UPLOAD_GONE'), { uploadId: null, refusals: 2 });
  // The same upload goes on.
  assert.deepEqual(afterRefusal(sent, 'UPLOAD_INCOMPLETE'), { refusals: 2 });
  assert.deepEqual(afterRefusal(sent, 'FILE_UNKNOWN'), { photoId: null });
  assert.deepEqual(afterRefusal(sent, 'OFFLINE'), {});
});

test('a file that was refused completely only comes again when someone asks', () => {
  const refused = file('a', { failure: 'UPLOAD_CORRUPT', refusals: 4 });
  assert.equal(retried(refused, false), null);
  // One more refusal is enough then.
  assert.deepEqual(retried(refused, true), { ...refused, failure: null, refusals: 3 });
  const other = file('a', { failure: 'DATABASE_FAILED' });
  assert.deepEqual(retried(other, false), { ...other, failure: null });
  assert.equal(retried(file('a'), true), null);
});

test('announces the files of a photo together', () => {
  const jpeg = file('jpeg', { photo: 'p' });
  const raw = file('raw', { photo: 'p', capturedAt: null, kind: 'raw' });
  const other = file('other');
  const next = (files: QueuedFile[], notReady: string[] = [], alone: string[] = []) =>
    nextAnnouncement(files, ({ id }) => !notReady.includes(id), new Set(alone)).map(({ id }) => id);
  assert.deepEqual(next([raw, other, jpeg]), ['raw', 'jpeg', 'other']);
  // Without a time, it would become a photo of its own.
  assert.deepEqual(next([raw, other, jpeg], ['jpeg']), ['other']);
  assert.deepEqual(next([raw, jpeg], ['raw']), ['jpeg']);
  assert.deepEqual(next([raw, { ...jpeg, photoId: 'known' }]), ['raw']);
  assert.deepEqual(next([raw, { ...jpeg, failure: 'DEVICE_FILE_MISSING' }]), ['raw']);
  // One import at a time.
  assert.deepEqual(next([file('a'), file('b', { importId: 'later' })]), ['a']);
  assert.deepEqual(next([raw, jpeg], [], ['raw', 'jpeg']), ['jpeg']);
  assert.deepEqual(next([raw, { ...jpeg, photoId: 'known' }], [], ['raw']), ['raw']);
  const many = Array.from({ length: 99 }, (_, index) => file(`${index}`));
  // Two do not fit anymore.
  assert.equal(next([...many, raw, jpeg]).length, 99);
});

test('content is only in the library when the original has arrived there', () => {
  const duplicates = ['stored', 'waiting', 'failed', 'cleaned up'].map((name) => ({
    name,
    hash: `hash of ${name}`,
  }));
  const files = [
    file('stored', { stored: true }),
    file('waiting', { photoId: 'announced' }),
    file('failed', { failure: 'UPLOAD_CORRUPT' }),
  ];
  assert.deepEqual(sortDuplicates(duplicates, files), {
    inLibrary: ['stored', 'cleaned up'],
    waiting: ['waiting', 'failed'],
  });
});
