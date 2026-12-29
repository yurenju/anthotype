import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { AppError } from '../../../shared/errors.ts';
import type { CheckFiles, Photo } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { lookOf } from '../device/testing/device.ts';
import type { EditedPicture } from '../sync/pictures.ts';
import { KnownPhotos, showWaitingLooks } from './known-photos.ts';

/** A photo with one file, whose hash is `hash of <id>`. */
const photoOf = (id: string, preview = 'v1') =>
  ({ id, preview, files: [{ hash: `hash of ${id}` }] }) as Photo;

let stored: Map<string, Photo>;
let edited: Set<string> | null;
/** What the cloud has of the steps, by the id. */
let revisions: Map<string, number>;
let openId: string | null;
let library: Map<string, Photo>;
let isOnline: boolean;
let isLoggedIn: boolean;
let requests: string[];
let beforeAnswer: Promise<void> | null;
let beforeWrite: Promise<void> | null;
let known: KnownPhotos;

const open = () =>
  new KnownPhotos({
    store: {
      tryReadAll: async () => ok([...stored.values()]),
      tryWrite: async (photo) => {
        await beforeWrite;
        stored.set(photo.id, photo);
        return ok(null);
      },
      tryRemove: async (ids) => {
        for (const id of ids) stored.delete(id);
        return ok(null);
      },
      tryClear: async () => {
        stored.clear();
        return ok(null);
      },
    },
    edited: () =>
      edited &&
      new Map([...edited].map((id) => [`hash of ${id}`, { revision: revisions.get(id) ?? 0 }])),
    isOpen: (id) => id === openId,
    mayKeep: () => isLoggedIn,
    tryApi: async <T>(path: string, init?: RequestInit): Promise<Result<T>> => {
      requests.push(path);
      await beforeAnswer;
      const refuse = (code: 'OFFLINE' | 'NOT_FOUND') =>
        failed(new AppError({ code, stage: 'test', message: '' }));
      if (!isOnline) return refuse('OFFLINE');
      if (path === '/api/files/check') {
        const { files } = JSON.parse(init?.body as string) as CheckFiles;
        const photos = files.map((file) => {
          const id = 'hash' in file ? file.hash.replace('hash of ', '') : '';
          return library.has(id) ? id : null;
        });
        return ok({ files: photos.map((id) => (id ? 'stored' : 'new')), photos } as T);
      }
      const photo = library.get(path.split('/').at(-1) ?? '');
      return photo ? ok(photo as T) : refuse('NOT_FOUND');
    },
  });

beforeEach(() => {
  mock.method(console, 'warn', () => {});
  stored = new Map();
  edited = new Set();
  revisions = new Map();
  openId = null;
  library = new Map(['a', 'b', 'c'].map((id) => [id, photoOf(id)]));
  isOnline = true;
  isLoggedIn = true;
  requests = [];
  beforeAnswer = null;
  beforeWrite = null;
  known = open();
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

test('a photo that was edited here is known without a network, also after a reload', async () => {
  known.note(photoOf('a'));
  assert.equal(await known.find('a'), null);
  edited?.add('a');
  await known.refresh();
  // The cloud has just said it, so nobody asks again.
  assert.deepEqual(requests, []);
  known = open();
  isOnline = false;
  assert.deepEqual(await known.find('a'), photoOf('a'));
  assert.deepEqual(await known.findByFile('hash of a'), photoOf('a'));
  assert.equal(await known.find('b'), null);
});

test('photos from earlier visits are asked for, once there is a network', async () => {
  edited = new Set(['a', 'b', 'from elsewhere']);
  isOnline = false;
  await known.refresh();
  assert.deepEqual([...stored.keys()], []);
  isOnline = true;
  await known.refresh();
  assert.deepEqual([...stored.keys()], ['a', 'b']);
  requests = [];
  await known.refresh();
  assert.deepEqual(requests, []);
  // The import has brought it into the library.
  library.set('from elsewhere', photoOf('from elsewhere'));
  await known.lookAgain();
  assert.equal(stored.size, 3);
});

test('what the cloud says later replaces it, and a photo without steps is forgotten', async () => {
  edited = new Set(['a', 'b']);
  await known.refresh();
  known.note(photoOf('a', 'v2'));
  await settled();
  assert.equal(stored.get('a')?.preview, 'v2');
  edited = new Set(['a']);
  await known.refresh();
  assert.deepEqual([...stored.keys()], ['a']);
  // Nobody has read the records yet, which does not mean that there are none.
  edited = null;
  await known.refresh();
  assert.equal(stored.size, 1);
});

test('after a logout nothing is left, also not from answers on their way', async () => {
  edited = new Set(['a', 'b']);
  known.note(photoOf('a'));
  await settled();
  const answer = Promise.withResolvers<void>();
  beforeAnswer = answer.promise;
  const refreshing = known.refresh();
  await settled();
  isLoggedIn = false;
  await known.clear();
  answer.resolve();
  await refreshing;
  assert.equal(stored.size, 0);
  assert.equal(await known.find('a'), null);

  // Another tab logs out while this one writes.
  isLoggedIn = true;
  const write = Promise.withResolvers<void>();
  beforeWrite = write.promise;
  known.note(photoOf('b'));
  await settled();
  isLoggedIn = false;
  write.resolve();
  await settled();
  assert.equal(stored.size, 0);
});

test('pictures that wait for the cloud are shown, for the photos that are known', async () => {
  edited = new Set(['a', 'b']);
  await known.refresh();
  const pictureOf = (exposure: number): EditedPicture => ({
    ...{ ...lookOf(exposure), step: 's', isOriginal: false, madeAt: 0 },
  });
  const pictures = new Map([
    ['hash of a', pictureOf(1)],
    ['hash of b', pictureOf(2)],
    ['hash of c', pictureOf(3)],
  ]);
  const shown: [string, string, EditedPicture | null][] = [];
  await showWaitingLooks(
    {
      tryListIds: async () => ok([...pictures.keys()]),
      tryRead: async (id) => ok(pictures.get(id) ?? null),
    },
    known,
    { show: async (...look) => void shown.push(look) },
  );
  assert.deepEqual(shown, [
    ['a', 'hash of a', pictureOf(1)],
    ['b', 'hash of b', pictureOf(2)],
  ]);
});

/** The answer of the cloud after so many changes of the steps. */
const editedPhoto = (id: string, revision: number, preview = 'v1') =>
  ({ ...photoOf(id, preview), files: [{ hash: `hash of ${id}`, edits: { revision } }] }) as Photo;

test('once the cloud has new steps or a new picture, it is asked again', async () => {
  edited = new Set(['a', 'b']);
  await known.refresh();
  requests = [];
  // Every step would be one more question.
  openId = 'a';
  revisions.set('a', 1);
  await known.refresh();
  assert.deepEqual(requests, []);
  library.set('a', editedPhoto('a', 2));
  revisions.set('a', 2);
  openId = null;
  await known.refresh();
  await known.refresh();
  assert.deepEqual(requests, ['/api/photos/a']);
  assert.deepEqual(stored.get('a'), editedPhoto('a', 2));
  library.set('a', editedPhoto('a', 2, 'v2'));
  openId = 'a';
  // Without a network, it is not forgotten.
  isOnline = false;
  await known.renew('hash of a');
  isOnline = true;
  await known.refresh();
  assert.equal(stored.get('a')?.preview, 'v2');
  // An older copy of the database was put back.
  revisions.set('b', 7);
  requests = [];
  await known.refresh();
  await known.refresh();
  assert.deepEqual(requests, ['/api/photos/b']);
});

test('it only says that a photo is stored when the next visit finds it', async () => {
  edited?.add('a');
  const { promise, resolve } = Promise.withResolvers<void>();
  beforeWrite = promise;
  known.note(photoOf('a'));
  await known.refresh();
  // This page knows it already, but closing it now would lose it.
  assert.ok(await known.find('a'));
  assert.equal(await known.isStored('hash of a'), false);
  resolve();
  await settled();
  assert.equal(await known.isStored('hash of a'), true);
});
