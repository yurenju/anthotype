// The migration that gives every file steps of its own, on a database that
// already has some.
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test } from 'vitest';
import { type EditsBatch, editsPath } from '../../shared/edits.ts';
import type { FileKind } from '../../shared/library.ts';
import { createLoggedIn } from './client.ts';
import { createDevice, createFile, type Device, EVENING, read } from './photos.ts';

const IS_NEW = /^0009/;
const before = env.MIGRATIONS.filter(({ name }) => name < '0009');
const step = (id: string) => ({ id, name: `步驟 ${id}` });

let device: Device;
/** Files that were added before the migration. */
let files: Record<string, { hash: string; photoId: string }>;

const run = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();

beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, before);
  device = createDevice(await createLoggedIn());
  files = {};
  const add = async (name: string, kind: FileKind, minute: number) => {
    const { file } = await createFile({ name, kind, capturedAt: EVENING + minute * 60_000 });
    const [added] = await device.add([file]);
    files[name] = { hash: file.hash, photoId: added?.photoId ?? '' };
  };
  await add('a.jpg', 'jpeg', 1);
  await add('a.dng', 'raw', 1);
  await add('b.dng', 'raw', 2);
  await add('c.dng', 'raw', 3);
  expect(files['a.jpg']?.photoId).toBe(files['a.dng']?.photoId);
  const insert = `INSERT INTO edits (photo_id, file, revision, write, steps, current, edited_at,
    pictured, edited_thumbnail, edited_preview, edited_ratio, edited_color)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const steps = 'INSERT INTO edit_steps (photo_id, id, position, data) VALUES (?, ?, ?, ?)';
  const [a, b] = [files['a.jpg'], files['b.dng']];
  await run("UPDATE photos SET preview = 'aaaabbbb' WHERE id = ?", a?.photoId);
  // The JPG, with what the library shows of it, and a step that came early.
  await run(
    ...([insert, a?.photoId, a?.hash, 7, 'w7', 3, 2, 5000] as const),
    ...['y', '11112222', '33334444', 1500, 255],
  );
  for (const [i, id] of ['o', 'x', 'y'].entries()) {
    await run(steps, a?.photoId, id, i, JSON.stringify(step(id)));
  }
  await run(steps, a?.photoId, 'z', null, JSON.stringify(step('z')));
  // Of the other one, only the first steps have arrived.
  await run(insert, b?.photoId, b?.hash, 0, null, 0, 0, 0, null, null, null, null, null);
  await run(steps, b?.photoId, 'o', null, JSON.stringify(step('o')));
});

const migrate = () => applyD1Migrations(env.DB, env.MIGRATIONS);

test('the steps stay with their file, with everything about them', async () => {
  expect(env.MIGRATIONS.some(({ name }) => IS_NEW.test(name))).toBe(true);
  const { change, photos } = await device.first();
  const all = async (sql: string) => (await env.DB.prepare(sql).all()).results;
  const edits = await all('SELECT * FROM edits ORDER BY file');
  const [a, b] = [files['a.jpg'], files['b.dng']];
  const steps = await all('SELECT id, position, data FROM edit_steps ORDER BY id, position');
  await migrate();
  expect(await all('SELECT * FROM edits ORDER BY file')).toEqual(edits);
  expect(await all('SELECT id, position, data FROM edit_steps ORDER BY id, position')).toEqual(
    steps,
  );
  expect(await all("SELECT DISTINCT file FROM edit_steps WHERE id = 'y'")).toEqual([
    { file: a?.hash },
  ]);
  // Nothing of it looks new to other devices.
  expect(await device.first()).toMatchObject({ change, photos });
  // Which file its preview shows was not written down until now.
  const photo = await device.photo(a?.photoId ?? '');
  expect(photo).toMatchObject({ thumbnail: '11112222', originalPreview: 'aaaabbbb' });
  expect(photo.files.map(({ preview }) => preview)).toEqual([null, null]);
  const batch = await read<EditsBatch>(await device.request(editsPath(a?.hash ?? '')));
  expect(batch).toMatchObject({ revision: 7, write: 'w7', current: 2, editedAt: 5000 });
  expect(batch.pictured).toBe('y');
  expect(batch.steps).toEqual([step('o'), step('x'), step('y')]);
  expect(await read(await device.request(editsPath(b?.hash ?? '')))).toMatchObject({
    revision: 0,
    steps: [],
  });
});

test('afterwards the other file can have steps too, and all go away with their files', async () => {
  await migrate();
  const raw = files['a.dng'];
  const body = {
    ...{ write: crypto.randomUUID(), after: null, keep: 0, ids: ['o'], steps: [step('o')] },
    ...{ current: 0, editedAt: EVENING },
  };
  const init = { method: 'PUT', body: JSON.stringify(body) };
  expect(await read(await device.request(editsPath(raw?.hash ?? ''), init))).toMatchObject({
    revision: 1,
  });
  const count = async (table: string) =>
    (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
  expect([await count('edits'), await count('edit_steps')]).toEqual([3, 6]);
  await run('DELETE FROM files WHERE photo_id = ?', raw?.photoId);
  expect([await count('edits'), await count('edit_steps')]).toEqual([1, 1]);
});
