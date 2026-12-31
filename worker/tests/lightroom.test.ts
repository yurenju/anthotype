import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test } from 'vitest';
import {
  type CheckedFiles,
  type FirstBatch,
  type Flag,
  type NewFile,
  PART_SIZE,
  type PhotoUpdate,
  type Stars,
} from '../../shared/library.ts';
import {
  type BroughtMarks,
  type CheckedLightroom,
  type LightroomMarks,
  MAX_LIGHTROOM_PHOTOS,
  type WithdrawnFile,
} from '../../shared/lightroom.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { INSERT_PHOTOS } from '../src/library/sql.ts';
import { createLoggedIn } from './client.ts';
import { createMeter } from './meter.ts';
import {
  codeOf,
  createContent,
  createDevice,
  createFile,
  type Device,
  read,
  sha256,
} from './photos.ts';

const ID = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);

let device: Device;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
});

/** Everything that it says about one photo. */
const checkAll = async (id: string, hash: string | null) =>
  (
    await read<CheckedLightroom>(
      await device.post('/api/lightroom/check', { photos: [{ id, hash }] }),
    )
  ).photos[0];
const check = async (id: string, hash: string | null) => {
  const { state, isMarked } = (await checkAll(id, hash)) ?? {};
  return { state, isMarked };
};
const bring = async (...photos: LightroomMarks[]) =>
  (await read<BroughtMarks>(await device.post('/api/lightroom/marks', { photos }))).unknown;
const change = (...photos: PhotoUpdate[]) =>
  device.request('/api/photos', { method: 'PATCH', body: JSON.stringify({ photos }) });
const marksOf = async (id: string): Promise<[Flag, Stars]> => {
  const { flag, stars } = await device.photo(id);
  return [flag, stars];
};
/** Until nothing of it is left. */
async function erase(photo: string) {
  await change({ id: photo, trashed: true });
  await read(await device.post('/api/trash/erase', { photos: [photo] }));
  await read(await device.post('/api/trash/erase/continue'));
}
async function add(more: Partial<NewFile> = {}) {
  const made = await createFile(more);
  const [added] = await device.add([made.file]);
  return { ...made, hash: made.file.hash, photo: added?.photoId as string };
}

test('the cloud says what it has of each photo', async () => {
  const { hash, content } = await add();
  expect(await check(ID, 'f'.repeat(64))).toEqual({ state: 'new', isMarked: false });
  expect(await check(ID, null)).toEqual({ state: 'new', isMarked: false });
  expect(await check(ID, hash)).toEqual({ state: 'waiting', isMarked: false });
  await device.upload(hash, content);
  expect(await check(ID, hash)).toEqual({ state: 'stored', isMarked: false });
  await bring({ id: ID, hash, flag: 1, stars: 3 });
  expect(await check(ID, hash)).toEqual({ state: 'stored', isMarked: true });
});

test('answers come in the order of the questions', async () => {
  const { hash } = await add();
  const photos = Array.from({ length: 30 }, (_, i) => ({
    id: `${ID}-${i}`,
    hash: i === 17 ? hash : null,
  }));
  const answer = await read<CheckedLightroom>(
    await device.post('/api/lightroom/check', { photos }),
  );
  expect(answer.photos.map(({ state }) => state)).toEqual(
    photos.map((_, i) => (i === 17 ? 'waiting' : 'new')),
  );
});

test('marks come once: what someone takes away here stays away', async () => {
  const { hash, photo } = await add();
  const marks = { id: ID, hash, flag: 1, stars: 4 } as const;
  const before = await device.first();
  expect(await bring(marks)).toEqual([]);
  expect(await marksOf(photo)).toEqual([1, 4]);
  // Other devices hear of it.
  expect((await device.changes(before.change)).photos.map(([id]) => id)).toEqual([photo]);
  await change({ id: photo, flag: 0, stars: 0 });
  // The same again, and later with what Lightroom says by then.
  await bring(marks);
  await bring({ ...marks, stars: 5 });
  expect(await marksOf(photo)).toEqual([0, 0]);
});

test('sending the same again right away changes nothing', async () => {
  const { hash } = await add();
  const marks = { id: ID, hash, flag: -1, stars: 2 } as const;
  await bring(marks);
  const { change } = await device.first();
  expect(await bring(marks)).toEqual([]);
  expect((await device.first()).change).toBe(change);
});

test('what someone has said here before is kept, and only the rest is filled in', async () => {
  const starred = await add({ name: 'IMG_1.JPG' });
  const flagged = await add({ name: 'IMG_2.JPG' });
  await change({ id: starred.photo, stars: 2 }, { id: flagged.photo, flag: -1 });
  await bring(
    { id: ID, hash: starred.hash, flag: 1, stars: 5 },
    { id: OTHER, hash: flagged.hash, flag: 1, stars: 5 },
  );
  expect(await marksOf(starred.photo)).toEqual([1, 2]);
  expect(await marksOf(flagged.photo)).toEqual([-1, 5]);
});

/** The two files of one photo. */
async function addPair() {
  const jpeg = await add({ name: 'IMG_7.JPG' });
  const raw = await add({ name: 'IMG_7.CR3', kind: 'raw' });
  expect(raw.photo).toBe(jpeg.photo);
  return { jpeg, raw, photo: jpeg.photo };
}

test('of a JPEG and a RAW, the higher stars count, and keeping comes before rejecting', async () => {
  const cases: [first: [Flag, Stars], second: [Flag, Stars], both: [Flag, Stars]][] = [
    [
      [0, 2],
      [1, 5],
      [1, 5],
    ],
    [
      [-1, 5],
      [1, 2],
      [1, 5],
    ],
    [
      [1, 1],
      [-1, 0],
      [1, 1],
    ],
    [
      [0, 0],
      [-1, 3],
      [-1, 3],
    ],
  ];
  for (const isTogether of [true, false]) {
    for (const [index, [first, second, both]] of cases.entries()) {
      const { jpeg, raw, photo } = await addPair();
      const own = `${ID}-${isTogether}-${index}`;
      const sent: LightroomMarks[] = [
        { id: `${own}-1`, hash: jpeg.hash, flag: first[0], stars: first[1] },
        { id: `${own}-2`, hash: raw.hash, flag: second[0], stars: second[1] },
      ];
      if (isTogether) await bring(...sent);
      else for (const one of sent) await bring(one);
      expect(await marksOf(photo)).toEqual(both);
      await erase(photo);
    }
  }
});

test('the second file does not change what someone has said after the first', async () => {
  const { jpeg, raw, photo } = await addPair();
  await bring({ id: ID, hash: jpeg.hash, flag: 1, stars: 2 });
  await change({ id: photo, flag: 0, stars: 1 });
  await bring({ id: OTHER, hash: raw.hash, flag: -1, stars: 5 });
  expect(await marksOf(photo)).toEqual([0, 1]);
});

test('the second file does not change what someone had said before the first', async () => {
  const { jpeg, raw, photo } = await addPair();
  await change({ id: photo, stars: 2, flag: -1 });
  await bring({ id: ID, hash: jpeg.hash, flag: -1, stars: 2 });
  await bring({ id: OTHER, hash: raw.hash, flag: 1, stars: 5 });
  expect(await marksOf(photo)).toEqual([-1, 2]);
});

test('a photo that was deleted here does not come back', async () => {
  const { hash, content, photo } = await add();
  await device.upload(hash, content);
  await bring({ id: ID, hash, flag: 0, stars: 0 });
  await change({ id: photo, trashed: true });
  expect(await check(ID, hash)).toEqual({ state: 'removed', isMarked: true });
  await erase(photo);
  expect(await check(ID, hash)).toEqual({ state: 'removed', isMarked: true });
  // Another catalog does not know its hash, or has another one.
  expect((await check(ID, null))?.state).toBe('removed');
  expect((await check(ID, 'f'.repeat(64)))?.state).toBe('removed');
  // Someone has imported the file itself again.
  const { file } = await createFile({ hash });
  await device.add([file]);
  expect(await check(ID, hash)).toEqual({ state: 'waiting', isMarked: true });
});

test('neither does one that was deleted before its original and its marks came', async () => {
  const { hash, photo } = await add();
  await erase(photo);
  expect(await check(ID, hash)).toEqual({ state: 'removed', isMarked: false });
  expect(await bring({ id: ID, hash, flag: 1, stars: 1 })).toEqual([ID]);
});

test('an original that never arrived can still come, although its marks have', async () => {
  const { hash } = await add();
  await bring({ id: ID, hash, flag: 1, stars: 1 });
  expect(await check(ID, hash)).toEqual({ state: 'waiting', isMarked: true });
});

test('a photo in the trash without its original can still be completed there', async () => {
  const { hash, content, photo } = await add();
  await change({ id: photo, trashed: true });
  expect(await check(ID, hash)).toEqual({ state: 'waiting-in-trash', isMarked: false });
  await device.upload(hash, content);
  expect(await check(ID, hash)).toEqual({ state: 'removed', isMarked: false });
  expect(await device.list()).toEqual([]);
});

// -- What cannot come after all --

const IMPORT = '11111111-1111-4111-8111-111111111111';
const THUMBNAIL = createContent(200, 7);
async function announce(more: Partial<NewFile> = {}, importId = IMPORT) {
  const made = await createFile(more);
  const [added] = await device.add([made.file], importId);
  return { ...made, hash: made.file.hash, photo: added?.photoId as string };
}
const withdraw = async (hash: string, photoId: string, importId = IMPORT) =>
  (
    await read<WithdrawnFile>(
      await device.post('/api/lightroom/withdraw', { hash, photoId, importId }),
    )
  ).state;
const months = async () => (await read<FirstBatch>(await device.request('/api/photos'))).months;
const sendThumbnail = async (photo: string) =>
  read(
    await device.send(
      'PUT',
      `/api/photos/${photo}/thumbnail?hash=${await sha256(THUMBNAIL)}&ratio=1.5&color=1`,
      THUMBNAIL,
      'image/webp',
    ),
  );
const keysOf = async () => (await env.FILES.list()).objects.map(({ key }) => key);

test('a photo that cannot come leaves the library, and may come another time', async () => {
  const { file, hash, content, photo } = await announce();
  await sendThumbnail(photo);
  await bring({ id: ID, hash, flag: 1, stars: 3 });
  const before = await device.first();
  expect(await withdraw(hash, photo)).toBe('withdrawn');
  expect(await device.list()).toEqual([]);
  expect(await months()).toEqual([]);
  expect(await keysOf()).toEqual([]);
  // Other devices hear of it.
  expect((await device.changes(before.change)).photos).toEqual([[photo]]);
  // An answer that never came, and nothing more happens.
  const { change } = await device.first();
  expect(await withdraw(hash, photo)).toBe('withdrawn');
  expect((await device.first()).change).toBe(change);
  // It is not one of those that someone has deleted.
  expect(await check(ID, hash)).toEqual({ state: 'new', isMarked: false });
  const checked = await read<CheckedFiles>(
    await device.post('/api/files/check', { files: [{ hash }] }),
  );
  expect(checked.erased).toEqual([]);
  // Another device has heard of the photo and would like to send it.
  const [again] = await device.add([
    { ...file, photoId: crypto.randomUUID(), belongsTo: photo, orNew: true },
  ]);
  expect(again?.erased).toBeUndefined();
  await device.upload(hash, content);
  await bring({ id: ID, hash, flag: 1, stars: 3 });
  expect(await marksOf(again?.photoId as string)).toEqual([1, 3]);
  expect((await device.list()).length).toBe(1);
});

test('pictures that did not leave go when it is asked again', async () => {
  const { hash, photo } = await announce();
  await withdraw(hash, photo);
  await env.FILES.put(`thumbnails/${photo}/12345678`, 'late');
  expect(await withdraw(hash, photo)).toBe('withdrawn');
  expect(await keysOf()).toEqual([]);
  // But never those of a photo that is there.
  const other = await announce({ name: 'IMG_2.JPG' });
  await sendThumbnail(other.photo);
  await withdraw(hash, other.photo);
  expect((await keysOf()).length).toBe(1);
});

test('of a photo with two files, only the one that cannot come goes', async () => {
  const jpeg = await announce({ name: 'IMG_7.JPG' });
  const raw = await announce({ name: 'IMG_7.CR3', kind: 'raw' });
  expect(raw.photo).toBe(jpeg.photo);
  await device.upload(raw.hash, raw.content);
  await sendThumbnail(jpeg.photo);
  const before = await device.first();
  expect(before.photos[0]?.[5]).toBe(1);
  expect(await withdraw(jpeg.hash, jpeg.photo)).toBe('withdrawn');
  const after = await device.first();
  // Nothing waits anymore, and the picture is still there.
  expect(after.photos.map((row) => [row[0], row[5]])).toEqual([[raw.photo, 0]]);
  expect(after.photos[0]?.[4]).toBeTruthy();
  expect(after.change).toBeGreaterThan(before.change);
  expect(after.months).toEqual(before.months);
  const { files } = await device.photo(raw.photo);
  expect(files.map((file) => file.name)).toEqual(['IMG_7.CR3']);
  expect((await keysOf()).length).toBe(2);
});

test('nothing goes that another device or a person may still need', async () => {
  // Another device has announced the same file, and waits with its copy.
  const shared = await announce({ name: 'IMG_1.JPG' });
  const other = crypto.randomUUID();
  await device.add([{ ...shared.file, photoId: crypto.randomUUID() }], other);
  // Its original is safe already.
  const stored = await announce({ name: 'IMG_2.JPG' });
  await device.upload(stored.hash, stored.content);
  // It is in the trash, and would come back with the next import.
  const trashed = await announce({ name: 'IMG_3.JPG' });
  await change({ id: trashed.photo, trashed: true });
  // Nobody knows anymore who has announced it.
  const old = await announce({ name: 'IMG_4.JPG' });
  await env.DB.prepare('DELETE FROM imports WHERE photo_id = ?').bind(old.photo).run();
  // Someone has edited it.
  const edited = await announce({ name: 'IMG_5.JPG' });
  await env.DB.prepare(
    `INSERT INTO edits (file, photo_id, revision, steps, current, edited_at)
     VALUES (?, ?, 1, 1, 0, 0)`,
  )
    .bind(edited.hash, edited.photo)
    .run();
  const { change: before } = await device.first();
  for (const { hash, photo } of [shared, trashed, old, edited]) {
    expect(await withdraw(hash, photo)).toBe('kept');
  }
  expect(await withdraw(shared.hash, shared.photo, other)).toBe('kept');
  expect(await withdraw(stored.hash, stored.photo)).toBe('stored');
  expect((await device.first()).change).toBe(before);
  expect((await device.list()).length).toBe(4);
});

test('an upload that is still running does not bring it back', async () => {
  const content = createContent(PART_SIZE + 10, 3);
  const { file } = await createFile({}, content);
  const [added] = await device.add([file], IMPORT);
  const upload = crypto.randomUUID();
  await read(await device.start(upload, file.hash));
  await read(await device.sendPart(upload, 1, content));
  expect(await withdraw(file.hash, added?.photoId as string)).toBe('withdrawn');
  expect(await codeOf(await device.sendPart(upload, 2, content))).toBe('UPLOAD_GONE');
  const left = await env.DB.prepare('SELECT count(*) AS n FROM uploads').first<{ n: number }>();
  expect(left?.n).toBe(0);
  // An original that arrives at this very moment is looked for later.
  const stray = await env.DB.prepare('SELECT hash FROM strays').first<{ hash: string }>();
  expect(stray?.hash).toBe(file.hash);
});

test('it also leaves the albums', async () => {
  const { hash, photo } = await announce();
  const album = crypto.randomUUID();
  await device.request('/api/albums', {
    method: 'PATCH',
    body: JSON.stringify({ albums: [{ id: album, name: 'One' }], photos: [[album, photo, 1]] }),
  });
  await withdraw(hash, photo);
  const left = await env.DB.prepare('SELECT count(*) AS n FROM album_photos').first<{
    n: number;
  }>();
  expect(left?.n).toBe(0);
});

test('a request to take something back has to be complete', async () => {
  const fine = { hash: 'f'.repeat(64), importId: IMPORT, photoId: IMPORT };
  for (const wrong of [{ hash: 'F' }, { importId: '1' }, { photoId: null }]) {
    const response = await device.post('/api/lightroom/withdraw', { ...fine, ...wrong });
    expect(response.status).toBe(400);
  }
  expect((await device.post('/api/lightroom/withdraw', null)).status).toBe(400);
});

test('what is not complete is refused', async () => {
  const hash = 'f'.repeat(64);
  const fine = { id: ID, hash, flag: 0, stars: 0 };
  const wrong = [
    { ...fine, id: '' },
    { ...fine, id: "x'); DROP" },
    { ...fine, hash: 'F' },
    { ...fine, flag: 2 },
    { ...fine, stars: 6 },
    null,
  ];
  for (const photo of wrong) {
    const response = await device.post('/api/lightroom/marks', { photos: [photo] });
    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('REQUEST_INVALID');
  }
  const many = Array.from({ length: MAX_LIGHTROOM_PHOTOS + 1 }, () => fine);
  for (const path of ['check', 'marks']) {
    expect((await device.post(`/api/lightroom/${path}`, { photos: many })).status).toBe(400);
    expect((await device.post(`/api/lightroom/${path}`, {})).status).toBe(400);
  }
});

test('the migration keeps the photos that are there', async () => {
  await reset();
  const all = env.MIGRATIONS;
  const mine = all.findIndex(({ name }) => name.startsWith('0012'));
  await applyD1Migrations(env.DB, all.slice(0, mine));
  const { photos } = createFakeLibrary({ photos: 50 });
  await env.DB.prepare(INSERT_PHOTOS).bind(JSON.stringify(photos)).run();
  const list = () => env.DB.prepare('SELECT * FROM photos ORDER BY id').all();
  const before = (await list()).results;
  await applyD1Migrations(env.DB, all);
  expect((await list()).results).toEqual(before);
});

test('500 photos are cheap to ask for and to mark', async () => {
  const meter = createMeter();
  await reset();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  device = createDevice(await createLoggedIn({ DB: meter.DB }));
  const made = await Promise.all(
    Array.from({ length: MAX_LIGHTROOM_PHOTOS }, (_, i) => createFile({ name: `IMG_${i}.JPG` })),
  );
  for (let i = 0; i < made.length; i += 100) {
    await device.add(made.slice(i, i + 100).map(({ file }) => file));
  }
  const photos = made.map(({ file }, i) => ({ id: `${ID}${i}`, hash: file.hash }));
  const [, asked] = await meter.measure(() => device.post('/api/lightroom/check', { photos }));
  const marks = photos.map((photo) => ({ ...photo, flag: 1, stars: 3 }));
  const [response, brought] = await meter.measure(() =>
    device.post('/api/lightroom/marks', { photos: marks }),
  );
  expect(await read<BroughtMarks>(response)).toEqual({ unknown: [] });
  console.log(
    `500 photos from Lightroom: ${asked.read} rows read to ask, ` +
      `${brought.written} written and ${brought.read} read to mark, ${brought.queries} queries`,
  );
  expect(asked.read).toBeLessThan(5 * photos.length);
  // The row and its place in the index, and the same of the photo.
  expect(brought.written).toBeLessThanOrEqual(4 * photos.length + 5);
  expect(brought.read).toBeLessThan(30 * photos.length);
  expect(brought.queries).toBeLessThan(10);
});

test('the cloud says which file it has, and whose direction has had its turn', async () => {
  const { file, hash, photo } = await add();
  expect(await checkAll(ID, hash)).toEqual({
    ...{ state: 'waiting', isMarked: false, hasAlbums: false, isTurned: false },
    file: { hash, size: file.size, photo },
  });
  expect((await checkAll(ID, 'f'.repeat(64)))?.file).toBeNull();
  const marks = { id: ID, hash, flag: 0, stars: 2 } as const;
  // A page from before does not say anything about it.
  await bring(marks);
  // Lightroom does not have to know the hash anymore.
  expect(await checkAll(ID, null)).toMatchObject({ isTurned: false, file: { hash } });
  await bring({ ...marks, stars: 5, turned: true });
  expect(await checkAll(ID, hash)).toMatchObject({ isMarked: true, isTurned: true });
  expect(await marksOf(photo)).toEqual([0, 2]);
  // With the marks, when nothing has to be turned.
  const other = await add({ name: 'IMG_2.JPG' });
  await bring({ id: OTHER, hash: other.hash, flag: 0, stars: 0, turned: true });
  expect((await checkAll(OTHER, other.hash))?.isTurned).toBe(true);
});
