import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test } from 'vitest';
import {
  type Flag,
  MAX_PHOTOS_PER_UPDATE,
  type PhotoRow,
  type PhotoUpdate,
  type Stars,
  type UpdatedPhotos,
} from '../../shared/library.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { INSERT_PHOTOS } from '../src/library/sql.ts';
import { createLoggedIn } from './client.ts';
import { codeOf, createDevice, createFile, type Device, read } from './photos.ts';

const UNKNOWN = '99999999-0000-4000-8000-000000000001';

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

const patch = (body: unknown) =>
  device.request('/api/photos', { method: 'PATCH', body: JSON.stringify(body) });
const update = async (...photos: PhotoUpdate[]) => read<UpdatedPhotos>(await patch({ photos }));
/** What the last number of a row says about the flag and the stars, see `PhotoRow`. */
const marksOf = (row: PhotoRow | undefined): [Flag, Stars] => {
  const flags = row?.[5] ?? 0;
  return [flags & 8 ? 1 : flags & 16 ? -1 : 0, (flags >> 5) as Stars];
};
const marks = async () => {
  const rows = new Map((await device.list()).map((row) => [row[0], row]));
  return ids.map((id) => marksOf(rows.get(id)));
};

test('a photo without marks says so, and a marked one shows them everywhere', async () => {
  const [first = '', second = ''] = ids;
  expect(await marks()).toEqual([
    [0, 0],
    [0, 0],
    [0, 0],
  ]);
  const { change } = await device.first();
  await update({ id: first, flag: 1, stars: 3 }, { id: second, flag: -1 });
  expect(await marks()).toEqual([
    [1, 3],
    [-1, 0],
    [0, 0],
  ]);
  const changes = await device.changes(change);
  expect(changes.photos.map((row) => row[0]).toSorted()).toEqual([first, second].toSorted());
  expect(
    changes.photos.map((row) => marksOf(row as PhotoRow)).toSorted(([a], [b]) => a - b),
  ).toEqual([
    [-1, 0],
    [1, 3],
  ]);
  expect(await device.photo(first)).toMatchObject({ flag: 1, stars: 3 });
});

test('two devices that change different fields keep both', async () => {
  const [id = ''] = ids;
  await update({ id, stars: 4 });
  await update({ id, flag: 1 });
  expect((await marks())[0]).toEqual([1, 4]);
  // The last one counts, for its field only.
  await update({ id, stars: 0 });
  expect((await marks())[0]).toEqual([1, 0]);
});

test('every photo gets a change number of its own, and the answer names the last one', async () => {
  const before = await device.first();
  const { change, library, unknown } = await update(...ids.map((id) => ({ id, flag: 1 as const })));
  expect({ change, library, unknown }).toEqual({
    change: before.change + 3,
    library: before.library,
    unknown: [],
  });
  const { results } = await env.DB.prepare('SELECT change FROM photos ORDER BY change').all();
  expect(results).toEqual([4, 5, 6].map((number) => ({ change: number })));
  expect((await device.first()).change).toBe(6);
  // Someone who reads the changes in between gets the rest later.
  expect((await device.changes(5, library)).photos).toHaveLength(1);
});

test('the same values again write nothing', async () => {
  const [first = '', second = ''] = ids;
  const sent: PhotoUpdate[] = [
    { id: first, flag: 1 },
    { id: second, stars: 2 },
  ];
  const answer = await update(...sent);
  expect(await update(...sent)).toEqual(answer);
  // Only one of the two is different.
  const { change } = await update({ id: first, flag: 1 }, { id: second, stars: 5 });
  expect(change).toBe(answer.change + 1);
  expect((await device.changes(answer.change)).photos.map(([id]) => id)).toEqual([second]);
  await update();
  expect((await device.first()).change).toBe(change);
});

test('photos that the library does not have are named, and the others are marked', async () => {
  const [first = '', gone = ''] = ids;
  await env.DB.batch([
    env.DB.prepare('UPDATE library SET last_change = 4'),
    env.DB.prepare('UPDATE photos SET deleted = 1, change = 4 WHERE id = ?').bind(gone),
  ]);
  const { unknown, change } = await update(
    { id: UNKNOWN, flag: 1 },
    { id: gone, flag: 1 },
    { id: first, flag: 1 },
  );
  expect(unknown.toSorted()).toEqual([gone, UNKNOWN].toSorted());
  expect(change).toBe(5);
  expect((await marks())[0]).toEqual([1, 0]);
});

test('a number that was given out without a photo is not given out again', async () => {
  // An import that only writes to `imports` uses one.
  await env.DB.prepare('UPDATE library SET last_change = 40').run();
  expect((await update({ id: ids[0] as string, stars: 1 })).change).toBe(41);
});

test('marks stay when a photo gets another file, or is edited', async () => {
  const [id = ''] = ids;
  await update({ id, flag: -1, stars: 2 });
  const { file } = await createFile({ name: 'IMG_1.DNG', kind: 'raw' });
  const [added] = await device.add([file]);
  expect(added?.photoId).toBe(id);
  expect((await marks())[0]).toEqual([-1, 2]);
});

test('what is no mark is refused, and nothing is written', async () => {
  const [id = '', other = ''] = ids;
  const wrong: unknown[] = [
    undefined,
    {},
    { photos: 'x' },
    { photos: [null] },
    { photos: [{ id: 'x', flag: 1 }] },
    { photos: [{ id }] },
    { photos: [{ id, flag: 2 }] },
    { photos: [{ id, flag: '1' }] },
    { photos: [{ id, flag: null }] },
    { photos: [{ id, stars: 6 }] },
    { photos: [{ id, stars: -1 }] },
    { photos: [{ id, stars: 1.5 }] },
    // Nobody could say which one counts.
    {
      photos: [
        { id, stars: 1 },
        { id, stars: 2 },
      ],
    },
    { photos: Array(MAX_PHOTOS_PER_UPDATE + 1).fill({ id, flag: 1 }) },
  ];
  for (const body of wrong) {
    const response = await patch(body);
    expect(response.status, JSON.stringify(body)?.slice(0, 80)).toBe(400);
    expect(await codeOf(response)).toBe('REQUEST_INVALID');
  }
  await patch({
    photos: [
      { id: other, flag: 1 },
      { id, flag: 7 },
    ],
  });
  expect((await device.first()).change).toBe(3);
});

test('a library from before the marks has none, and can be marked', async () => {
  await reset();
  const before = env.MIGRATIONS.findIndex(({ name }) => name.includes('marks'));
  await applyD1Migrations(env.DB, env.MIGRATIONS.slice(0, before));
  const { photos } = createFakeLibrary({ photos: 3 });
  await env.DB.batch([
    env.DB.prepare('UPDATE library SET last_change = 3'),
    env.DB.prepare(INSERT_PHOTOS).bind(JSON.stringify(photos)),
  ]);
  const saved = await env.DB.prepare('SELECT * FROM photos ORDER BY id').all();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  device = createDevice(await createLoggedIn());
  ids = photos.map(({ id }) => id);
  const { results } = await env.DB.prepare('SELECT * FROM photos ORDER BY id').all();
  expect(results).toMatchObject(saved.results.map((row) => ({ ...row, flag: 0, stars: 0 })));
  await update({ id: ids[1] as string, flag: 1 });
  expect((await marks())[1]).toEqual([1, 0]);
});
