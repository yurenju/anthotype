import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QueuedFile } from './queue.ts';
import {
  ageOfList,
  afterRefusal,
  filesGoneWith,
  isFinished,
  nextAnnouncement,
  photoIds,
  retried,
  sortDuplicates,
  withoutGone,
} from './rules.ts';

const EVENING = Date.UTC(2026, 11, 24, 18);

const file = (id: string, change: Partial<QueuedFile> = {}): QueuedFile => ({
  id,
  photo: id,
  photoId: null,
  joins: null,
  checked: false,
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
  const stored = { stored: true, photoId: 'known' };
  assert.equal(isFinished(file('a', stored)), true);
  assert.equal(isFinished(file('a', { ...stored, needsImages: true })), false);
  assert.equal(isFinished(file('a', { ...stored, imagesToSend: ['preview'] })), false);
  assert.equal(isFinished(file('a')), false);
  // The answer says whether the library needs its images.
  assert.equal(isFinished(file('a', { ...stored, photoId: null })), false);
});

test('counts how often everything had to be sent again', () => {
  const sent = file('a', { uploadId: 'upload', refusals: 1 });
  assert.deepEqual(afterRefusal(sent, 'UPLOAD_CORRUPT'), { uploadId: null, refusals: 2 });
  assert.deepEqual(afterRefusal(sent, 'UPLOAD_GONE'), { uploadId: null, refusals: 2 });
  // The same upload goes on.
  assert.deepEqual(afterRefusal(sent, 'UPLOAD_INCOMPLETE'), { refusals: 2 });
  // Its photo may be gone, and then the file must not become a new one.
  const known = { ...sent, photoId: 'known' };
  assert.deepEqual(afterRefusal(known, 'FILE_UNKNOWN'), {
    photoId: null,
    acceptedInto: 'known',
  });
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
  // The library knows where a stored one belongs, so it need not wait for the others.
  const scan = file('scan', { photo: 'p', capturedAt: null });
  assert.deepEqual(next([raw, { ...scan, stored: true }], ['raw']), ['scan']);
  // One import at a time.
  assert.deepEqual(next([file('a'), file('b', { importId: 'later' })]), ['a']);
  assert.deepEqual(next([raw, jpeg], [], ['raw', 'jpeg']), ['jpeg']);
  assert.deepEqual(next([raw, { ...jpeg, photoId: 'known' }], [], ['raw']), ['raw']);
  const many = Array.from({ length: 99 }, (_, index) => file(`${index}`));
  // Two do not fit anymore.
  assert.equal(next([...many, raw, jpeg]).length, 99);
});

test('files of one photo have the id that the library knows', () => {
  const [jpeg, raw, other] = [
    file('jpeg', { photo: 'p' }),
    file('raw', { photo: 'p' }),
    file('other'),
  ];
  const ids = (...files: QueuedFile[]) => files.map(photoIds(files));
  assert.deepEqual(ids(jpeg, raw, other), ['p', 'p', 'other']);
  assert.deepEqual(ids({ ...jpeg, photoId: 'known' }, raw), ['known', 'known']);
  // Not announced, but the library has said where it belongs.
  assert.deepEqual(ids(jpeg, { ...raw, joins: 'known' }), ['known', 'known']);
});

test('a photo that is gone takes along what the cloud had accepted, and its choice', () => {
  const [jpeg, raw, other] = [
    file('jpeg', { photo: 'p', choice: 'first', photoId: 'known' }),
    file('raw', { photo: 'p', choice: 'first' }),
    file('other', { photoId: 'another' }),
  ];
  const gone = (...files: QueuedFile[]) =>
    filesGoneWith(files, new Set(['known'])).map(({ id }) => id);
  assert.deepEqual(gone(jpeg, raw, other), ['jpeg', 'raw']);
  assert.deepEqual(gone(jpeg, { ...raw, choice: 'second' }, other), ['jpeg']);
  // The library or the trash has it, but the cloud did not hear of this choice.
  assert.deepEqual(gone({ ...jpeg, photoId: null, joins: 'known' }, raw), []);
  // It has to be announced once more.
  const again = { ...jpeg, photoId: null, acceptedInto: 'known' };
  assert.deepEqual(gone(again, raw), ['jpeg', 'raw']);
  // Older pages do not know what a choice is. They removed copies early.
  const { choice: _, ...old } = jpeg;
  assert.deepEqual(gone(old, file('raw', { photo: 'p' })), ['jpeg', 'raw']);
  const there = { ...old, photoId: null, joins: 'known', stored: true };
  assert.deepEqual(gone(there, file('raw', { photo: 'p' })), ['jpeg']);
});

test('a file belongs where its choice is now, not where an earlier one was', () => {
  const files = [
    file('old', { photo: 'p', choice: 'first', photoId: 'gone' }),
    file('jpeg', { photo: 'p', choice: 'second', photoId: 'new' }),
    file('raw', { photo: 'p', choice: 'second', joins: 'gone' }),
  ];
  assert.deepEqual(files.map(photoIds(files)), ['gone', 'new', 'new']);
});

test('a record that was removed does not come back', () => {
  const [here, gone] = [file('here'), file('gone')];
  const images = { thumbnail: new Blob(), preview: new Blob() };
  const changes = {
    put: [here, gone],
    images: [here, gone].map(({ id }): [string, typeof images] => [id, images]),
    remove: ['other'],
  };
  assert.deepEqual(withoutGone(changes, new Set(['gone'])), {
    put: [here],
    images: [['here', images]],
    remove: ['other'],
  });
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

test('marks from Lightroom are seen soon, and not every few seconds for hours', () => {
  const at = (state: 'running' | 'paused' | 'done', news: number) => ({ state, news });
  assert.equal(ageOfList(at('running', 1), at('running', 1)), null);
  assert.equal(ageOfList(at('running', 1), at('running', 2)), 'a little old');
  // Only marks were left, and they were there within a second.
  assert.equal(ageOfList(at('running', 1), at('done', 2)), 'old');
  assert.equal(ageOfList(at('running', 2), at('done', 2)), 'old');
  assert.equal(ageOfList(at('paused', 2), at('paused', 3)), 'old');
  assert.equal(ageOfList(null, at('done', 1)), 'old');
  // It was opened again, or someone has seen how it ended.
  assert.equal(ageOfList(null, at('paused', 0)), null);
  assert.equal(ageOfList(at('done', 3), null), null);
});
