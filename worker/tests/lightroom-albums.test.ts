import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test, vi } from 'vitest';
import type { AlbumChanges, AlbumUpdate } from '../../shared/albums.ts';
import type { NewFile } from '../../shared/library.ts';
import {
  type BringAlbums,
  type BroughtAlbums,
  type CheckedLightroom,
  MAX_LIGHTROOM_ENTRIES,
  MAX_LIGHTROOM_PHOTOS,
} from '../../shared/lightroom.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { INSERT_PHOTOS } from '../src/library/sql.ts';
import { createLoggedIn } from './client.ts';
import { createMeter } from './meter.ts';
import { codeOf, createDevice, createFile, type Device, read } from './photos.ts';

vi.setConfig({ testTimeout: 30_000 });

/** What Lightroom calls them. */
const [TRIP, WALK] = ['1', '2'].map((digit) => digit.repeat(32)) as [string, string];
const idOf = (number: number) => `${'a'.repeat(28)}${String(number).padStart(4, '0')}`;

let device: Device;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
});

/** A photo from Lightroom, whose flag and stars have come. */
async function add(number: number, more: Partial<NewFile> = {}) {
  const { file } = await createFile({ name: `IMG_${number}.JPG`, ...more });
  const [added] = await device.add([file]);
  const marks = { id: idOf(number), hash: file.hash, flag: 0, stars: 0 };
  await read(await device.post('/api/lightroom/marks', { photos: [marks] }));
  return added?.photoId as string;
}
type Sent = Record<string, { name: string; cover?: number | null; photos: number[] }>;
/** The way the page puts it together. */
function toRequest(sent: Sent): BringAlbums {
  const albums = Object.entries(sent);
  const numbers = new Set(albums.flatMap(([, { photos }]) => photos));
  return {
    albums: albums.map(([id, { name, cover = null }]) => ({
      ...{ id, name, album: crypto.randomUUID(), cover: cover === null ? null : idOf(cover) },
    })),
    photos: [...numbers].map((number) => ({
      id: idOf(number),
      albums: albums.filter(([, { photos }]) => photos.includes(number)).map(([id]) => id),
    })),
  };
}
const send = async (request: BringAlbums) =>
  read<BroughtAlbums>(await device.post('/api/lightroom/albums', request));
const bring = (sent: Sent) => send(toRequest(sent));
const patch = async (albums: AlbumUpdate[], photos: [string, string, 1 | 0][] = []) =>
  read(
    await device.request('/api/albums', {
      method: 'PATCH',
      body: JSON.stringify({ albums, photos }),
    }),
  );
const changes = async () => {
  const { library } = await device.first();
  return read<AlbumChanges>(await device.request(`/api/albums/changes?after=0&library=${library}`));
};
/** As a device sees them: the name, the photos and the cover. */
async function albums() {
  const { albums, photos } = await changes();
  return albums
    .filter(([, , deleted]) => !deleted)
    .map(([id, name, , cover]) => ({
      ...{ name, cover: cover ?? null },
      photos: photos
        .filter(([album, , isIn]) => album === id && isIn)
        .map(([, photo]) => photo)
        .toSorted(),
    }))
    .toSorted((a, b) => (a.name < b.name ? -1 : 1));
}
const albumId = async (name: string) =>
  (await changes()).albums.find((album) => album[1] === name)?.[0] as string;
const checkAll = async (id: string, albums: string[] = []) =>
  read<CheckedLightroom>(
    await device.post('/api/lightroom/check', { photos: [{ id, hash: null }], albums }),
  );
async function erase(photo: string) {
  const body = JSON.stringify({ photos: [{ id: photo, trashed: true }] });
  await device.request('/api/photos', { method: 'PATCH', body });
  await read(await device.post('/api/trash/erase', { photos: [photo] }));
  await read(await device.post('/api/trash/erase/continue'));
}

test('albums come with their photos and their cover, and every device hears of it', async () => {
  const [one, two] = [await add(1), await add(2)];
  const { change } = await device.first();
  const answer = await bring({
    [TRIP]: { name: 'Trip', cover: 2, photos: [1, 2] },
    [WALK]: { name: 'Walk', photos: [2] },
  });
  expect(answer.unknown).toEqual([]);
  expect(answer.albums.length).toBe(2);
  expect(await albums()).toEqual([
    { name: 'Trip', cover: two, photos: [one, two].toSorted() },
    { name: 'Walk', cover: null, photos: [two] },
  ]);
  const { library } = await device.first();
  const news = await read<AlbumChanges>(
    await device.request(`/api/albums/changes?after=${change}&library=${library}`),
  );
  expect([news.albums.length, news.photos.length]).toEqual([2, 3]);
});

test('the same request again changes nothing, also when both come at once', async () => {
  await add(1);
  const request = toRequest({ [TRIP]: { name: 'Trip', cover: 1, photos: [1] } });
  // Another tab has made up another id.
  const other = toRequest({ [TRIP]: { name: 'Trip', cover: 1, photos: [1] } });
  const answers = await Promise.all([send(request), send(other), send(request)]);
  expect(new Set(answers.map(({ albums }) => albums[0])).size).toBe(1);
  const { change } = await device.first();
  expect((await send(request)).unknown).toEqual([]);
  expect((await device.first()).change).toBe(change);
  expect((await albums()).length).toBe(1);
});

test('an album that is here already gets the photos, and keeps the cover that someone chose', async () => {
  const [one, two] = [await add(1), await add(2)];
  const [trip, walk, old] = [1, 2, 3].map(() => crypto.randomUUID()) as [string, string, string];
  await patch(
    [
      { id: old, name: 'Trip', deleted: true },
      { id: trip, name: 'Trip', cover: one },
      { id: walk, name: 'Walk' },
    ],
    [[trip, one, 1]],
  );
  const answer = await bring({
    [TRIP]: { name: 'Trip', cover: 2, photos: [2] },
    [WALK]: { name: 'Walk', cover: 2, photos: [2] },
  });
  expect(answer.albums.toSorted()).toEqual([trip, walk].toSorted());
  expect(await albums()).toEqual([
    { name: 'Trip', cover: one, photos: [one, two].toSorted() },
    { name: 'Walk', cover: two, photos: [two] },
  ]);
});

test('albums of Lightroom with the same name become one', async () => {
  const photos = [await add(1), await add(2)];
  await bring({ [TRIP]: { name: 'Trip', photos: [1] }, [WALK]: { name: 'Trip', photos: [2] } });
  expect(await albums()).toEqual([{ name: 'Trip', cover: null, photos: photos.toSorted() }]);
});

test('an album with another name by now is still the same one', async () => {
  const one = await add(1);
  await bring({ [TRIP]: { name: 'Trip', photos: [1] } });
  await patch([{ id: await albumId('Trip'), name: 'Holidays' }]);
  // Someone has made one with the old name.
  await patch([{ id: crypto.randomUUID(), name: 'Trip' }]);
  const two = await add(2);
  await bring({ [TRIP]: { name: 'Trip', photos: [1, 2] } });
  expect(await albums()).toEqual([
    { name: 'Holidays', cover: null, photos: [one, two].toSorted() },
    { name: 'Trip', cover: null, photos: [] },
  ]);
});

test('an album that someone has deleted does not come back, nor does anything go into it', async () => {
  await add(1);
  await bring({ [TRIP]: { name: 'Trip', photos: [1] } });
  await patch([{ id: await albumId('Trip'), deleted: true }]);
  await add(2);
  const answer = await bring({ [TRIP]: { name: 'Trip', cover: 2, photos: [1, 2] } });
  expect(answer).toEqual({ unknown: [], albums: [] });
  expect(await albums()).toEqual([]);
  expect((await changes()).photos.length).toBe(1);
  expect((await checkAll(idOf(2), [TRIP, WALK])).deletedAlbums).toEqual([TRIP]);
});

test('a photo that someone has taken out stays out, also when its other file comes', async () => {
  const jpeg = await add(7);
  await bring({ [TRIP]: { name: 'Trip', photos: [7] } });
  await patch([], [[await albumId('Trip'), jpeg, 0]]);
  await bring({ [TRIP]: { name: 'Trip', photos: [7] } });
  // Its RAW is in another album as well.
  const { file } = await createFile({ name: 'IMG_7.CR3', kind: 'raw' });
  const [raw] = await device.add([file]);
  expect(raw?.photoId).toBe(jpeg);
  const marks = { id: idOf(8), hash: file.hash, flag: 0, stars: 0 };
  await device.post('/api/lightroom/marks', { photos: [marks] });
  await bring({ [TRIP]: { name: 'Trip', photos: [8] }, [WALK]: { name: 'Walk', photos: [8] } });
  expect(await albums()).toEqual([
    { name: 'Trip', cover: null, photos: [] },
    { name: 'Walk', cover: null, photos: [jpeg] },
  ]);
});

test('the albums of a photo come once', async () => {
  const one = await add(1);
  expect((await checkAll(idOf(1))).photos[0]?.hasAlbums).toBe(false);
  await bring({ [TRIP]: { name: 'Trip', photos: [1] } });
  expect((await checkAll(idOf(1))).photos[0]?.hasAlbums).toBe(true);
  // Lightroom has put it into another one since.
  await bring({ [TRIP]: { name: 'Trip', photos: [1] }, [WALK]: { name: 'Walk', photos: [1] } });
  expect(await albums()).toEqual([{ name: 'Trip', cover: null, photos: [one] }]);
});

test('photos that are not here make no album, and can come later with the cover', async () => {
  expect(await bring({ [TRIP]: { name: 'Trip', cover: 1, photos: [1] } })).toEqual({
    ...{ unknown: [idOf(1)], albums: [] },
  });
  expect(await albums()).toEqual([]);
  const two = await add(2);
  await bring({ [TRIP]: { name: 'Trip', cover: 1, photos: [2] } });
  expect(await albums()).toEqual([{ name: 'Trip', cover: null, photos: [two] }]);
  const one = await add(1);
  await bring({ [TRIP]: { name: 'Trip', cover: 1, photos: [1] } });
  expect(await albums()).toEqual([{ name: 'Trip', cover: one, photos: [one, two].toSorted() }]);
  // Someone would rather have none.
  await patch([{ id: await albumId('Trip'), cover: null }]);
  await add(3);
  await bring({ [TRIP]: { name: 'Trip', cover: 1, photos: [3] } });
  expect((await albums())[0]?.cover).toBeNull();
});

test('a photo that was deleted for good comes into no album', async () => {
  await erase(await add(1));
  expect(await bring({ [TRIP]: { name: 'Trip', photos: [1] } })).toEqual({
    ...{ unknown: [idOf(1)], albums: [] },
  });
  expect(await albums()).toEqual([]);
});

test('strange requests are refused', async () => {
  const fine = toRequest({ [TRIP]: { name: 'Trip', photos: [1] } });
  const [album] = fine.albums;
  for (const body of [
    {},
    { ...fine, albums: [] },
    { ...fine, albums: [album, album] },
    { ...fine, albums: [{ ...album, name: ' ' }] },
    { ...fine, albums: [{ ...album, album: 'new' }] },
    { ...fine, photos: [{ id: idOf(1), albums: 'Trip' }] },
    { ...fine, photos: Array(MAX_LIGHTROOM_PHOTOS + 1).fill(fine.photos[0]) },
    {
      ...fine,
      photos: [{ id: idOf(1), albums: Array(MAX_LIGHTROOM_ENTRIES + 1).fill(TRIP) }],
    },
  ]) {
    expect(await codeOf(await device.post('/api/lightroom/albums', body))).toBe('REQUEST_INVALID');
  }
});

test('the table for them can be added to a library that has photos', async () => {
  await reset();
  const all = env.MIGRATIONS;
  const mine = all.findIndex(({ name }) => name.startsWith('0013'));
  await applyD1Migrations(env.DB, all.slice(0, mine));
  const { photos } = createFakeLibrary({ photos: 50 });
  await env.DB.prepare(INSERT_PHOTOS).bind(JSON.stringify(photos)).run();
  await env.DB.prepare("INSERT INTO albums (id, change, name) VALUES ('a', 1, 'Trip')").run();
  await env.DB.prepare(
    "INSERT INTO lightroom_photos (id, hash, request) VALUES ('b', 'c', 'd')",
  ).run();
  const everything = async () =>
    Promise.all(
      ['photos', 'albums', 'lightroom_photos'].map(
        async (table) => (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results,
      ),
    );
  const before = await everything();
  await applyD1Migrations(env.DB, all);
  expect(await everything()).toEqual(before);
});

test('500 photos in albums are cheap', async () => {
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
  const marks = made.map(({ file }, i) => ({ id: idOf(i), hash: file.hash, flag: 0, stars: 0 }));
  await read(await device.post('/api/lightroom/marks', { photos: marks }));
  // 150 albums are there already. The photos are in 50 more, each of them in one.
  await patch(
    Array.from({ length: 150 }, (_, i) => ({ id: crypto.randomUUID(), name: `Old ${i}` })),
  );
  const sent = Object.fromEntries(
    Array.from({ length: 50 }, (_, i) => [
      `${'c'.repeat(28)}${String(i).padStart(4, '0')}`,
      { name: `New ${i}`, cover: i, photos: made.map((_, j) => j).filter((j) => j % 50 === i) },
    ]),
  );
  const request = toRequest(sent);
  const [response, brought] = await meter.measure(() =>
    device.post('/api/lightroom/albums', request),
  );
  expect((await read<BroughtAlbums>(response)).albums.length).toBe(50);
  const turned = marks.map((photo) => ({ ...photo, turned: true }));
  const [, told] = await meter.measure(() =>
    device.post('/api/lightroom/marks', { photos: turned }),
  );
  console.log(
    `500 photos in 50 albums: ${brought.written} rows written and ${brought.read} read, ` +
      `${brought.queries} queries. To remember that they are turned: ${told.written} written ` +
      `and ${told.read} read`,
  );
  // The entry with its index, and that it was its turn. The rest is for the albums.
  expect(brought.written).toBeLessThanOrEqual(3 * 500 + 8 * 50 + 10);
  expect(brought.read).toBeLessThan(60 * 500);
  expect(told.written).toBeLessThanOrEqual(500 + 5);
});
