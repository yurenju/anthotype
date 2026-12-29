// Into the trash and back. What happens when it is emptied is in erase.test.ts.
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  AddedFiles,
  CheckedFiles,
  FirstTrashBatch,
  NewFile,
  PhotoUpdate,
  TrashBatch,
  TrashChanges,
  UpdatedPhotos,
} from '../../shared/library.ts';
import { PART_SIZE } from '../../shared/library.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { INSERT_PHOTOS } from '../src/library/sql.ts';
import { createLoggedIn } from './client.ts';
import { fillLibrary } from './fill.ts';
import {
  codeOf,
  createContent,
  createDevice,
  createFile,
  type Device,
  EVENING,
  read,
  sha256,
} from './photos.ts';

const NOVEMBER = Date.UTC(2026, 10, 3, 9);

let device: Device;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
});
afterEach(() => vi.useRealTimers());

const update = async (...photos: PhotoUpdate[]) =>
  read<UpdatedPhotos>(
    await device.request('/api/photos', { method: 'PATCH', body: JSON.stringify({ photos }) }),
  );
const trash = async () => read<FirstTrashBatch>(await device.request('/api/trash'));
const trashed = async () => (await trash()).photos.map(([[id]]) => id);
const months = async () => (await device.first()).months;
const listed = async () => (await device.list()).map(([id]) => id);
const add = async (more: Partial<NewFile> = {}) => {
  const { file, content } = await createFile(more);
  const [added] = await device.add([file]);
  return { file, content, id: added?.photoId ?? '' };
};
const timeOf = (id: string) =>
  env.DB.prepare('SELECT trashed_at FROM photos WHERE id = ?').bind(id).first('trashed_at');

describe('in and out', () => {
  test('a photo in the trash is not in the list, and comes back complete', async () => {
    const { id, file, content } = await add({ name: 'A.JPG' });
    const other = await add({ name: 'B.JPG', capturedAt: NOVEMBER });
    await device.upload(file.hash, content);
    await update({ id, flag: 1, stars: 4 });
    const [before] = await device.list();
    const photo = await device.photo(id);
    const { change, library } = await device.first();

    await update({ id, trashed: true });
    expect(await listed()).toEqual([other.id]);
    expect(await months()).toEqual([[202611, 1]]);
    // As if it was deleted, also for a page that does not know the trash.
    expect((await device.changes(change)).photos).toEqual([[id]]);
    expect(await trash()).toEqual({
      change: change + 1,
      library,
      photos: [[before, content.length, expect.any(Number)]],
      next: null,
    });
    expect(await device.photo(id)).toEqual(photo);
    const original = await device.request(`/api/files/${file.hash}`);
    expect(await sha256(new Uint8Array(await original.arrayBuffer()))).toBe(file.hash);

    await update({ id, trashed: false });
    expect(await trashed()).toEqual([]);
    expect((await device.changes(change)).photos).toEqual([before]);
    expect(await listed()).toEqual([id, other.id]);
    expect(await months()).toEqual([
      [202612, 1],
      [202611, 1],
    ]);
  });

  test('the cloud says when, and hearing it again does not start over', async () => {
    const { id } = await add();
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 5), toFake: ['Date'] });
    await update({ id, trashed: true });
    const { change } = await device.first();
    vi.setSystemTime(Date.UTC(2027, 0, 9));
    expect((await update({ id, trashed: true })).change).toBe(change);
    expect(await timeOf(id)).toBe(Date.UTC(2027, 0, 5));
    // Something else about it does not move it either.
    await update({ id, stars: 2 });
    await update({ id, trashed: true, stars: 3 });
    expect(await timeOf(id)).toBe(Date.UTC(2027, 0, 5));
    await update({ id, trashed: false });
    expect(await timeOf(id)).toBeNull();
    await update({ id, trashed: true });
    expect(await timeOf(id)).toBe(Date.UTC(2027, 0, 9));
  });

  test('the months count every photo that moves, and no other', async () => {
    // The last moment of a month, and one before 1970 with a fraction of a second.
    const times = [Date.UTC(2026, 11, 1) - 1, NOVEMBER, EVENING, Date.UTC(1969, 11, 31, 23) + 1];
    const photos: string[] = [];
    for (const [at, capturedAt] of times.entries()) {
      photos.push((await add({ name: `IMG_${at}.JPG`, capturedAt })).id);
    }
    const all = await months();
    expect(all).toEqual([
      [202612, 1],
      [202611, 2],
      [196912, 1],
    ]);
    const [first = '', ...rest] = photos;
    await update({ id: first, trashed: true });
    expect(await months()).toEqual([
      [202612, 1],
      [202611, 1],
      [196912, 1],
    ]);
    // One of them is there already, and one only gets a star.
    await update(...photos.slice(0, 3).map((id) => ({ id, trashed: true })), {
      id: photos[3] as string,
      stars: 1,
    });
    expect(await months()).toEqual([[196912, 1]]);
    await update(...[first, ...rest].map((id) => ({ id, trashed: false })));
    expect(await months()).toEqual(all);
    // One in, one out, in the same month.
    await update({ id: first, trashed: true });
    await update({ id: first, trashed: false }, { id: photos[1] as string, trashed: true });
    expect(await months()).toEqual([
      [202612, 1],
      [202611, 1],
      [196912, 1],
    ]);
  });

  test('only yes or no', async () => {
    const { id } = await add();
    for (const wrong of [1, null, 'true']) {
      const response = await device.request('/api/photos', {
        method: 'PATCH',
        body: JSON.stringify({ photos: [{ id, trashed: wrong }] }),
      });
      expect(await codeOf(response)).toBe('REQUEST_INVALID');
    }
    expect(await trashed()).toEqual([]);
  });
});

describe('the contents of the trash', () => {
  const changesOf = async (after: number, library: string) =>
    read<TrashChanges>(
      await device.request(`/api/trash/changes?after=${after}&library=${library}`),
    );

  test('its changes have what the list does not', async () => {
    const { id, file, content } = await add({ name: 'A.JPG' });
    await device.upload(file.hash, content);
    const other = await add({ name: 'B.JPG' });
    const { change, library } = await device.first();
    await update({ id, trashed: true });
    await update({ id: other.id, stars: 1 });
    const { photos, ...rest } = await changesOf(change, library);
    expect(rest).toMatchObject({ library, change: change + 2, more: false });
    expect(photos).toEqual([
      [expect.arrayContaining([id, EVENING]), content.length, expect.any(Number)],
      [[other.id], 0],
    ]);
    await update({ id, trashed: false });
    expect((await changesOf(change + 2, library)).photos).toEqual([[[id], 0]]);
    const old = await device.request(`/api/trash/changes?after=0&library=another`);
    expect(await codeOf(old)).toBe('LIST_OUTDATED');
  });

  test('only originals that have arrived take up space', async () => {
    const { id, file, content } = await add({ name: 'A.JPG' });
    const raw = await add({ name: 'A.DNG', kind: 'raw' });
    expect(raw.id).toBe(id);
    await update({ id, trashed: true });
    const bytes = async () => (await trash()).photos.map(([, bytes]) => bytes);
    expect(await bytes()).toEqual([0]);
    await device.upload(file.hash, content);
    expect(await bytes()).toEqual([content.length]);
    await device.upload(raw.file.hash, raw.content);
    expect(await bytes()).toEqual([content.length + raw.content.length]);
  });

  test('thousands come in batches, the last deleted first, and none is missing', async () => {
    const library = createFakeLibrary({ photos: 6000 });
    await fillLibrary(library);
    await env.DB.prepare(
      `UPDATE photos SET trashed_at = 1000 + (change % 7) WHERE change <= 5400`,
    ).run();
    const { results } = await env.DB.prepare(
      'SELECT id FROM photos WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC, id DESC',
    ).all<{ id: string }>();
    let batch: TrashBatch = await trash();
    const ids = batch.photos.map(([[id]]) => id);
    let requests = 1;
    for (; batch.next; requests++) {
      batch = await read(await device.request(`/api/trash?before=${batch.next}`));
      ids.push(...batch.photos.map(([[id]]) => id));
    }
    expect(ids).toEqual(results.map(({ id }) => id));
    expect(requests).toBe(3);
    expect(await codeOf(await device.request('/api/trash?before=x'))).toBe('REQUEST_INVALID');
  });
});

describe('while it is in the trash', () => {
  test('its upload goes on, and the original comes back unchanged', async () => {
    const large = createContent(PART_SIZE + 99);
    const { file } = await createFile({ name: 'A.DNG', kind: 'raw' }, large);
    const [added] = await device.add([file]);
    const id = added?.photoId ?? '';
    const upload = crypto.randomUUID();
    await device.start(upload, file.hash);
    await read(await device.sendPart(upload, 1, large));
    await update({ id, trashed: true });
    await read(await device.sendPart(upload, 2, large));
    expect(await read(await device.complete(upload))).toEqual({ state: 'stored' });
    const image = createContent(500);
    for (const query of ['thumbnail?ratio=1.5&color=7&', 'preview?']) {
      const path = `/api/photos/${id}/${query}hash=${await sha256(image)}`;
      expect((await device.send('PUT', path, image, 'image/webp')).status).toBe(200);
    }
    expect(await listed()).toEqual([]);
    const name = (await sha256(image)).slice(0, 8);
    expect((await trash()).photos).toEqual([
      [[id, EVENING, 1500, 7, name, 0], large.length, expect.any(Number)],
    ]);
    await update({ id, trashed: false });
    const original = await device.request(`/api/files/${file.hash}`);
    expect(await sha256(new Uint8Array(await original.arrayBuffer()))).toBe(file.hash);
    expect(await device.list()).toEqual([[id, EVENING, 1500, 7, name, 0]]);
  });

  test('another device that still edits it stores its steps, and it stays there', async () => {
    const { id, file } = await add();
    await update({ id, trashed: true });
    const step = 'imported';
    const write = crypto.randomUUID();
    const edits = {
      ...{ write, after: null, keep: 0, ids: [step], steps: [{ id: step }] },
      ...{ current: 0, editedAt: EVENING },
    };
    const response = await device.request(`/api/files/${file.hash}/edits`, {
      method: 'PUT',
      body: JSON.stringify(edits),
    });
    expect(response.status).toBe(200);
    expect(await listed()).toEqual([]);
    expect(await trashed()).toEqual([id]);
    await update({ id, trashed: false });
    expect((await device.photo(id)).edits).toMatchObject({ file: file.hash, revision: 1 });
  });
});

describe('importing it again', () => {
  const check = async (...files: object[]) =>
    read<CheckedFiles>(await device.post('/api/files/check', { files }));
  const nameOf = ({ name, size, capturedAt }: NewFile) => ({ name, size, capturedAt });
  const withHash = ({ hash, name, capturedAt }: NewFile) => ({ hash, name, capturedAt });
  const announce = async (...files: NewFile[]) =>
    (
      await read<AddedFiles>(
        await device.post('/api/files', { importId: crypto.randomUUID(), files }),
      )
    ).files;

  test('the quick look says that a file, or its photo, is in the trash', async () => {
    const { id, file, content } = await add({ name: 'A.JPG' });
    await device.upload(file.hash, content);
    const { file: raw } = await createFile({ name: 'A.DNG', kind: 'raw' });
    const { file: another } = await createFile({ name: 'B.JPG' });
    expect(await check(nameOf(file), nameOf(raw), nameOf(another))).toMatchObject({
      files: ['stored', 'new', 'new'],
      trashed: [null, null, null],
      erased: [],
    });
    await update({ id, trashed: true });
    expect(await check(nameOf(file), nameOf(raw), nameOf(another))).toEqual({
      files: ['stored', 'new', 'new'],
      photos: [null, null, null],
      trashed: [id, id, null],
      erased: [],
    });
    expect(await check(withHash(file), withHash(raw), withHash(another))).toEqual({
      files: ['stored', 'new', 'new'],
      photos: [id, null, null],
      trashed: [id, id, null],
      erased: [],
    });
  });

  test('a photo that is there comes before one in the trash', async () => {
    const { id, file } = await add({ name: 'A.JPG' });
    await update({ id, trashed: true });
    // From before anyone had said that it should come back.
    const again = await add({ name: 'A.JPG', size: file.size });
    expect(again.id).not.toBe(id);
    const { file: raw } = await createFile({ name: 'A.DNG', kind: 'raw' });
    expect(await check(nameOf(file), nameOf(raw), withHash(raw))).toEqual({
      files: ['waiting', 'new', 'new'],
      photos: [null, null, again.id],
      trashed: [null, null, null],
      erased: [],
    });
    const [added] = await announce({ ...raw, giveBack: true });
    expect(added?.photoId).toBe(again.id);
    expect(await trashed()).toEqual([id]);
  });

  test('without being chosen for that, it stays, and the answer says so', async () => {
    const { id, file, content } = await add({ name: 'A.JPG' });
    await device.upload(file.hash, content);
    await update({ id, trashed: true });
    const { change } = await device.first();
    const again = { ...file, photoId: crypto.randomUUID() };
    expect(await announce(again)).toMatchObject([{ photoId: id, stored: true, trashed: true }]);
    expect(await listed()).toEqual([]);
    expect(await trashed()).toEqual([id]);
    expect(await months()).toEqual([]);
    expect((await device.changes(change)).photos).toEqual([]);
  });

  test('another file of the photo does not join it in the trash by itself', async () => {
    const { id } = await add({ name: 'A.JPG' });
    await update({ id, trashed: true });
    const { file: raw } = await createFile({ name: 'A.DNG', kind: 'raw' });
    const [added] = await announce(raw);
    expect(added).toMatchObject({ photoId: raw.photoId });
    expect(added?.trashed).toBeUndefined();
    expect(await listed()).toEqual([raw.photoId]);
    expect(await months()).toEqual([[202612, 1]]);
  });

  test('another file joins it there when the device knows that they belong together', async () => {
    const { file: jpg } = await createFile({ name: 'IMG_7.JPG' });
    const { file: raw, content } = await createFile({ name: 'IMG_7.DNG', kind: 'raw' });
    await device.add([jpg]);
    await update({ id: jpg.photoId, trashed: true });
    const { change } = await device.first();
    const [added] = await device.add([{ ...raw, belongsTo: jpg.photoId }]);
    expect(added).toMatchObject({ photoId: jpg.photoId, trashed: true, stored: false });
    expect(await device.list()).toEqual([]);
    expect((await device.first()).months).toEqual([]);
    expect((await device.changes(change)).photos).toEqual([[jpg.photoId]]);
    await device.upload(raw.hash, content);
    await update({ id: jpg.photoId, trashed: false });
    expect((await device.photo(jpg.photoId)).files.map(({ name }) => name).toSorted()).toEqual([
      'IMG_7.DNG',
      'IMG_7.JPG',
    ]);
    expect((await device.first()).months).toEqual([[202612, 1]]);
    // Outside of the trash, and for a photo that nobody knows, the same rules hold as always.
    const { file: tif } = await createFile({ name: 'OTHER.TIF', kind: 'tiff' });
    const { file: png } = await createFile({ name: 'OTHER.PNG', kind: 'other' });
    const unknown = crypto.randomUUID();
    const others = await device.add([
      { ...tif, belongsTo: jpg.photoId },
      { ...png, belongsTo: unknown },
    ]);
    expect(others.map(({ photoId }) => photoId)).toEqual([tif.photoId, tif.photoId]);
    for (const wrong of [{ belongsTo: 'x' }, { orNew: 1 }]) {
      const body = { importId: unknown, files: [{ ...png, ...wrong }] };
      expect(await codeOf(await device.post('/api/files', body))).toBe('REQUEST_INVALID');
    }
  });

  test('chosen, the same file brings it back with its marks', async () => {
    const { id, file, content } = await add({ name: 'A.JPG' });
    await device.upload(file.hash, content);
    await update({ id, stars: 5, trashed: true });
    const again = { ...file, photoId: crypto.randomUUID(), giveBack: true };
    const [added] = await announce(again);
    expect(added).toMatchObject({ photoId: id, stored: true });
    expect(added?.trashed).toBeUndefined();
    expect(await listed()).toEqual([id]);
    expect((await device.photo(id)).stars).toBe(5);
    expect(await months()).toEqual([[202612, 1]]);
    // Sent again, and then once more after it was deleted another time: that is
    // another import, so this one has nothing to do with it.
    await announce(again);
    expect(await months()).toEqual([[202612, 1]]);
  });

  test('chosen, another file of it joins it and brings it back', async () => {
    const { id } = await add({ name: 'A.JPG' });
    await update({ id, trashed: true });
    const { file: raw } = await createFile({ name: 'A.DNG', kind: 'raw' });
    const { file: jpg } = await createFile({ name: 'A.HIF', kind: 'other' });
    const added = await announce(
      { ...raw, giveBack: true },
      // Not chosen for that itself, but its photo is there by now.
      jpg,
    );
    expect(added.map(({ photoId }) => photoId)).toEqual([id, id]);
    expect(await listed()).toEqual([id]);
    expect((await device.photo(id)).files).toHaveLength(3);
    expect(await months()).toEqual([[202612, 1]]);
    expect(await trashed()).toEqual([]);
  });

  test('a deletion that arrives in between is not lost', async () => {
    const { id, file } = await add({ name: 'A.JPG' });
    const { file: raw } = await createFile({ name: 'A.DNG', kind: 'raw' });
    let isFirst = true;
    const DB = new Proxy(env.DB, {
      get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        if (key !== 'batch') return typeof value === 'function' ? value.bind(target) : value;
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          // Right after the request has read, and before it writes.
          const isRead = isFirst;
          isFirst = false;
          if (isRead) await update({ id, trashed: true });
          return results;
        };
      },
    });
    const { tryAddFiles } = await import('../src/library/add.ts');
    const added = await tryAddFiles(
      { ...env, DB },
      { importId: crypto.randomUUID(), files: [raw] },
    );
    expect(added).toMatchObject({ ok: true, value: [{ photoId: raw.photoId }] });
    expect(await trashed()).toEqual([id]);
    expect(await listed()).toEqual([raw.photoId]);
    expect(await months()).toEqual([[202612, 1]]);
    expect(file.photoId).toBe(id);
  });
});

test('a library from before the trash has an empty one, and nothing of it is written', async () => {
  await reset();
  const before = env.MIGRATIONS.findIndex(({ name }) => name.includes('trash'));
  await applyD1Migrations(env.DB, env.MIGRATIONS.slice(0, before));
  const { photos, months: counted } = createFakeLibrary({ photos: 3 });
  await env.DB.batch([
    env.DB.prepare('UPDATE library SET last_change = 3'),
    env.DB.prepare(INSERT_PHOTOS).bind(JSON.stringify(photos)),
    ...counted.map((month) => env.DB.prepare('INSERT INTO months VALUES (?, ?)').bind(...month)),
  ]);
  const saved = await env.DB.prepare('SELECT * FROM photos ORDER BY id').all();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  const { results } = await env.DB.prepare('SELECT * FROM photos ORDER BY id').all();
  expect(results).toEqual(
    saved.results.map((row) => ({ ...row, trashed_at: null, erase_at: null })),
  );
  device = createDevice(await createLoggedIn());
  expect(await trashed()).toEqual([]);
  expect(await listed()).toHaveLength(3);
  const id = photos[1]?.id as string;
  await update({ id, trashed: true });
  expect(await trashed()).toEqual([id]);
  expect((await months()).reduce((sum, [, amount]) => sum + amount, 0)).toBe(2);
});
