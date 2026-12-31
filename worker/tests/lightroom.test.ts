import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test } from 'vitest';
import type { Flag, NewFile, PhotoUpdate, Stars } from '../../shared/library.ts';
import {
  type BroughtMarks,
  type CheckedLightroom,
  type LightroomMarks,
  MAX_LIGHTROOM_PHOTOS,
} from '../../shared/lightroom.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { INSERT_PHOTOS } from '../src/library/sql.ts';
import { createLoggedIn } from './client.ts';
import { createMeter } from './meter.ts';
import { codeOf, createDevice, createFile, type Device, read } from './photos.ts';

const ID = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);

let device: Device;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
});

const check = async (id: string, hash: string | null) =>
  (
    await read<CheckedLightroom>(
      await device.post('/api/lightroom/check', { photos: [{ id, hash }] }),
    )
  ).photos[0];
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
