import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  type AlbumChanges,
  type AlbumEntry,
  MAX_ALBUM_CHANGES,
  type UpdateAlbums,
  type UpdatedAlbums,
} from '../../shared/albums.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { INSERT_PHOTOS, SET_LAST_CHANGE } from '../src/library/sql.ts';
import { createLoggedIn } from './client.ts';
import { fillLibrary } from './fill.ts';
import { createMeter } from './meter.ts';
import { codeOf, createDevice, createFile, type Device, read } from './photos.ts';

vi.setConfig({ testTimeout: 30_000 });

const [TRIP, STREET, UNKNOWN] = [1, 2, 9].map(
  (number) => `${String(number).repeat(8)}-0000-4000-8000-000000000001`,
) as [string, string, string];

let device: Device;
let ids: string[];
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
  const files = await Promise.all(
    [1, 2, 3].map((number) => createFile({ name: `IMG_${number}.JPG` })),
  );
  await device.add(files.map(({ file }) => file));
  ids = files.map(({ file }) => file.photoId);
});

const patch = (body: unknown, by = device) =>
  by.request('/api/albums', { method: 'PATCH', body: JSON.stringify(body) });
const update = async (change: Partial<UpdateAlbums>, by = device) =>
  read<UpdatedAlbums>(await patch({ albums: [], photos: [], ...change }, by));
const put = (album: string, photos: readonly string[], isIn: 1 | 0 = 1) =>
  update({ photos: photos.map((photo): AlbumEntry => [album, photo, isIn]) });
const libraryId = async () => (await device.first()).library;
const changesSince = async (after: number, library?: string) =>
  device.request(`/api/albums/changes?after=${after}&library=${library ?? (await libraryId())}`);
/** Everything, the way a device puts it together. */
async function albums(by = device) {
  const names = new Map<string, string>();
  const photos = new Map<string, Set<string>>();
  let after = 0;
  for (let more = true; more;) {
    const changes = await read<AlbumChanges>(
      await by.request(`/api/albums/changes?after=${after}&library=${await libraryId()}`),
    );
    for (const [id, name, deleted] of changes.albums) {
      names.delete(id);
      if (!deleted) names.set(id, name);
    }
    for (const [album, photo, isIn] of changes.photos) {
      const own = photos.get(album) ?? new Set();
      if (isIn) own.add(photo);
      else own.delete(photo);
      photos.set(album, own);
    }
    ({ change: after, more } = changes);
  }
  return Object.fromEntries(
    [...names].map(([id, name]) => [name, [...(photos.get(id) ?? [])].toSorted()]),
  );
}
const setTrashed = (trashed: boolean, ...photos: string[]) =>
  device.request('/api/photos', {
    method: 'PATCH',
    body: JSON.stringify({ photos: photos.map((id) => ({ id, trashed })) }),
  });

test('one request makes an album with photos, and every device sees it', async () => {
  const before = await device.first();
  const [first = '', second = ''] = ids;
  const answer = await update({
    albums: [{ id: TRIP, name: '花蓮' }],
    photos: [
      [TRIP, first, 1],
      [TRIP, second, 1],
    ],
  });
  expect(answer).toEqual({ library: before.library, change: before.change + 3, unknown: [] });
  expect(await albums()).toEqual({ 花蓮: [first, second].toSorted() });

  // Taking one out only leaves a record of it for the devices that were away.
  await put(TRIP, [first], 0);
  const changes = await read<AlbumChanges>(await changesSince(answer.change));
  expect(changes).toEqual({
    ...{ library: before.library, change: answer.change + 1, more: false },
    ...{ albums: [], photos: [[TRIP, first, 0]] },
  });
  expect(await albums()).toEqual({ 花蓮: [second] });
});

test('sending it again changes nothing, and neither does what is already so', async () => {
  const change = {
    albums: [{ id: TRIP, name: '花蓮' }],
    photos: ids.map((photo): AlbumEntry => [TRIP, photo, 1]),
  };
  const first = await update(change);
  expect(await update(change)).toEqual(first);
  // It was never in there, so there is nothing to take out.
  await update({ albums: [{ id: STREET, name: '街頭' }] });
  const { change: last } = await put(STREET, ids, 0);
  expect(last).toBe(first.change + 1);
  const { results } = await env.DB.prepare('SELECT count(*) AS rows FROM album_photos').all();
  expect(results).toEqual([{ rows: 3 }]);
});

test('names may repeat, and one photo can be in many albums', async () => {
  const [photo = ''] = ids;
  await update({
    albums: [TRIP, STREET].map((id) => ({ id, name: '花蓮' })),
    photos: [
      [TRIP, photo, 1],
      [STREET, photo, 1],
    ],
  });
  const { albums: rows, photos } = await read<AlbumChanges>(await changesSince(0));
  expect(rows).toHaveLength(2);
  expect(photos).toHaveLength(2);
});

test('two devices keep what each has changed, and photos do not bring back an album', async () => {
  const [first = '', second = '', third = ''] = ids;
  await update({ albums: [{ id: TRIP, name: '花蓮' }] });
  await put(TRIP, [first, second]);
  await put(TRIP, [first], 0);
  await put(TRIP, [third]);
  await update({ albums: [{ id: TRIP, name: '台東' }] });
  expect(await albums()).toEqual({ 台東: [second, third].toSorted() });

  await update({ albums: [{ id: TRIP, deleted: true }] });
  // The other device has heard nothing of that.
  await put(TRIP, [first]);
  await update({ albums: [{ id: TRIP, name: '台東' }] });
  expect(await albums()).toEqual({});
  // Taking the deletion back gives everything back.
  await update({ albums: [{ id: TRIP, deleted: false }] });
  expect(await albums()).toEqual({ 台東: ids.toSorted() });
});

test('a photo in the trash keeps its place, and one that is erased does not', async () => {
  const [first = '', second = ''] = ids;
  await update({ albums: [{ id: TRIP, name: '花蓮' }] });
  await put(TRIP, [first, second]);
  await setTrashed(true, first);
  // Someone without a network has put it into another one before it was deleted.
  await update({ albums: [{ id: STREET, name: '街頭' }] });
  expect((await put(STREET, [first])).unknown).toEqual([]);
  expect(await albums()).toEqual({ 花蓮: [first, second].toSorted(), 街頭: [first] });

  await device.post('/api/trash/erase', { photos: [first] });
  // From here on, it does not come back into any album.
  expect((await put(TRIP, [first])).unknown).toEqual([[TRIP, first]]);
  await device.post('/api/trash/erase/continue');
  expect(await albums()).toEqual({ 花蓮: [second], 街頭: [] });
  expect((await put(TRIP, [first])).unknown).toEqual([[TRIP, first]]);
  expect(await albums()).toEqual({ 花蓮: [second], 街頭: [] });
});

/** The cover of each album that is there. */
const covers = async () => {
  const { albums: rows } = await read<AlbumChanges>(await changesSince(0));
  return Object.fromEntries(rows.map(([id, , , cover]) => [id, cover]));
};

test('a cover is a field of its own, and null takes it away', async () => {
  const [first = '', second = ''] = ids;
  await update({ albums: [{ id: TRIP, name: '花蓮' }] });
  expect(await covers()).toEqual({ [TRIP]: null });
  const set = await update({ albums: [{ id: TRIP, cover: first }] });
  expect(await covers()).toEqual({ [TRIP]: first });
  // A device that had the album already has to hear of it, but only once.
  const { albums: rows } = await read<AlbumChanges>(await changesSince(set.change - 1));
  expect(rows).toEqual([[TRIP, '花蓮', 0, first]]);
  expect(await update({ albums: [{ id: TRIP, cover: first }] })).toEqual(set);

  // Another device has renamed it meanwhile, and knows of no cover.
  await update({ albums: [{ id: TRIP, name: '台東' }] });
  await update({ albums: [{ id: TRIP, deleted: true }] });
  await update({ albums: [{ id: TRIP, deleted: false }] });
  expect(await covers()).toEqual({ [TRIP]: first });
  expect(await albums()).toEqual({ 台東: [] });
  await update({ albums: [{ id: TRIP, cover: null }] });
  expect(await covers()).toEqual({ [TRIP]: null });

  // A new album may have one from the start.
  await update({ albums: [{ id: STREET, name: '街頭', cover: second }] });
  expect(await covers()).toEqual({ [TRIP]: null, [STREET]: second });
});

test('a cover that the cloud does not have holds up nothing else', async () => {
  const [photo = ''] = ids;
  const { unknown } = await update({
    albums: [{ id: TRIP, name: '花蓮', cover: UNKNOWN }],
    photos: [[TRIP, photo, 1]],
  });
  expect(unknown).toEqual([]);
  expect(await albums()).toEqual({ 花蓮: [photo] });
});

test('says which photos and albums it does not know, and writes the others', async () => {
  const [photo = ''] = ids;
  const { unknown } = await update({
    albums: [
      { id: TRIP, name: '花蓮' },
      // Without a name, there is nothing to make an album from.
      { id: STREET, deleted: true },
    ],
    photos: [
      [TRIP, photo, 1],
      [TRIP, UNKNOWN, 1],
      [STREET, photo, 1],
    ],
  });
  expect(unknown).toEqual([
    [TRIP, UNKNOWN],
    [STREET, photo],
  ]);
  expect(await albums()).toEqual({ 花蓮: [photo] });
});

test('the numbers go on together with those of the photos, and a page from before gets no more than usual', async () => {
  const before = await device.first();
  await update({ albums: [{ id: TRIP, name: '花蓮' }] });
  await put(TRIP, ids);
  // The list only hears that there was something.
  expect(await device.changes(before.change)).toMatchObject({
    ...{ photos: [], change: before.change + 4, more: false },
  });
  const [photo = ''] = ids;
  await device.request('/api/photos', {
    method: 'PATCH',
    body: JSON.stringify({ photos: [{ id: photo, stars: 3 }] }),
  });
  expect((await device.first()).change).toBe(before.change + 5);
  expect((await put(TRIP, [photo], 0)).change).toBe(before.change + 6);
});

test('many changes come in steps, and nothing is missing', async () => {
  const library = createFakeLibrary({ photos: 6000 });
  await env.DB.batch(
    ['imports', 'files', 'photos', 'months'].map((name) => env.DB.prepare(`DELETE FROM ${name}`)),
  );
  await fillLibrary(library);
  const all = library.photos.map(({ id }) => id);
  await update({ albums: [{ id: TRIP, name: '花蓮' }] });
  for (let start = 0; start < all.length; start += MAX_ALBUM_CHANGES) {
    await put(TRIP, all.slice(start, start + MAX_ALBUM_CHANGES));
  }
  expect((await read<AlbumChanges>(await changesSince(0))).more).toBe(true);
  expect(await albums()).toEqual({ 花蓮: all.toSorted() });
});

test('refuses what makes no sense, and asks to start over after another database', async () => {
  const [photo = ''] = ids;
  const entry: AlbumEntry = [TRIP, photo, 1];
  for (const body of [
    null,
    {},
    { albums: [], photos: 'all' },
    { albums: [{ id: 'trip', name: '花蓮' }], photos: [] },
    { albums: [{ id: TRIP }], photos: [] },
    { albums: [{ id: TRIP, name: '' }], photos: [] },
    { albums: [{ id: TRIP, name: ' 花蓮' }], photos: [] },
    { albums: [{ id: TRIP, name: '花'.repeat(201) }], photos: [] },
    { albums: [{ id: TRIP, name: 1 }], photos: [] },
    { albums: [{ id: TRIP, deleted: 1 }], photos: [] },
    { albums: [{ id: TRIP, cover: 'photo' }], photos: [] },
    { albums: [{ id: TRIP, cover: 1 }], photos: [] },
    { albums: [TRIP, TRIP].map((id) => ({ id, name: '花蓮' })), photos: [] },
    { albums: [], photos: [[TRIP, photo]] },
    { albums: [], photos: [[TRIP, photo, true]] },
    { albums: [], photos: [[TRIP, 'photo', 1]] },
    { albums: [], photos: [entry, entry] },
    { albums: [{ id: TRIP, name: '花蓮' }], photos: Array(MAX_ALBUM_CHANGES).fill(entry) },
  ]) {
    const response = await patch(body);
    expect([response.status, await codeOf(response)]).toEqual([400, 'REQUEST_INVALID']);
  }
  expect((await update({ albums: [{ id: TRIP, name: '花'.repeat(200) }] })).unknown).toEqual([]);
  expect(await codeOf(await changesSince(0, UNKNOWN))).toBe('LIST_OUTDATED');
  expect(await codeOf(await changesSince(1000))).toBe('LIST_OUTDATED');
  expect(await codeOf(await device.request('/api/albums/changes'))).toBe('REQUEST_INVALID');
});

test('the tables come to a library that has photos, and none of them is written', async () => {
  const migrations = env.MIGRATIONS;
  const index = migrations.findIndex(({ name }) => name.includes('albums'));
  await reset();
  await applyD1Migrations(env.DB, migrations.slice(0, index));
  const { photos } = createFakeLibrary({ photos: 50 });
  await env.DB.prepare(INSERT_PHOTOS).bind(JSON.stringify(photos)).run();
  await env.DB.prepare(SET_LAST_CHANGE).bind(50).run();
  const everything = () => env.DB.prepare('SELECT * FROM photos ORDER BY id').all();
  const before = (await everything()).results;
  await applyD1Migrations(env.DB, migrations);
  expect((await everything()).results).toEqual(before);
  device = createDevice(await createLoggedIn());
  await update({ albums: [{ id: TRIP, name: '花蓮' }] });
  await put(TRIP, [photos[0]?.id ?? '']);
  expect(await albums()).toEqual({ 花蓮: [photos[0]?.id] });
});

test('1,000 photos in an album cost what docs/tech-stack.md says', async () => {
  await reset();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  const library = createFakeLibrary({ photos: 22_000 });
  await fillLibrary(library);
  const meter = createMeter();
  device = createDevice(await createLoggedIn({ DB: meter.DB }));
  const all = library.photos.map(({ id }) => id);
  const number = (index: number) => String(index).padStart(8, '0');
  const names = Array.from({ length: 150 }, (_, i) => `${number(i)}-0000-4000-8000-000000000001`);
  await update({ albums: names.map((id) => ({ id, name: '花蓮' })) });
  const some = all.slice(0, MAX_ALBUM_CHANGES);
  const [, added] = await meter.measure(() => put(names[0] ?? '', some));
  const [, again] = await meter.measure(() => put(names[0] ?? '', some));
  const [, removed] = await meter.measure(() => put(names[0] ?? '', some, 0));
  await setTrashed(true, ...all.slice(0, 20));
  await device.post('/api/trash/erase', { photos: all.slice(0, 20) });
  const [, erased] = await meter.measure(() => device.post('/api/trash/erase/continue'));
  const { change, library: id } = await device.first();
  const [, nothing] = await meter.measure(() => changesSince(change, id));
  const [answer, everything] = await meter.measure(() => changesSince(0, id));
  const kb = Math.round((await answer.arrayBuffer()).byteLength / 1000);
  console.log(JSON.stringify({ added, again, removed, erased, nothing, everything, kb }, null, 1));
  // Two for each photo: the row, and the index of its number.
  expect(added.written).toBeLessThan(2100);
  expect(removed.written).toBeLessThan(2100);
  // Looking at whether the login still holds is free.
  expect(again.written).toBe(0);
  // One look for each album and photo, because there is no index by photo.
  expect(erased.read).toBeLessThan(10_000);
  expect(nothing.read).toBeLessThan(20);
  // Filling the library takes seconds, as in scale.test.ts.
}, 60_000);
