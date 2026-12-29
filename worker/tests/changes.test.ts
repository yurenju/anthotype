import { env } from 'cloudflare:workers';
import { beforeEach, expect, test } from 'vitest';
import {
  type Changes,
  type FirstTrashBatch,
  isDeleted,
  type PhotoRow,
} from '../../shared/library.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { tryListChanges } from '../src/library/changes.ts';
import { createLoggedIn } from './client.ts';
import { fillLibrary } from './fill.ts';
import {
  changesPath,
  codeOf,
  createDevice,
  createFile,
  type Device,
  EVENING,
  read,
} from './photos.ts';

let device: Device;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
});

const addMany = async (amount: number, more = {}) => {
  const files = await Promise.all(
    Array.from({ length: amount }, () =>
      createFile({ name: `${crypto.randomUUID()}.jpg`, ...more }),
    ),
  );
  await device.add(files.map(({ file }) => file));
  return files.map(({ file }) => file.photoId);
};
/** What a later batch does when a photo is gone for good. */
const remove = (id: string) =>
  env.DB.batch([
    env.DB.prepare('DELETE FROM files WHERE photo_id = ?').bind(id),
    env.DB.prepare('UPDATE library SET last_change = last_change + 1'),
    env.DB.prepare(
      'UPDATE photos SET deleted = 1, change = (SELECT last_change FROM library) WHERE id = ?',
    ).bind(id),
  ]);

test('an empty library has an empty list', async () => {
  const library = expect.stringMatching(/^[0-9a-f]{32}$/);
  expect(await device.first()).toEqual({ library, change: 0, months: [], photos: [], next: null });
  expect(await device.changes(0)).toEqual({
    ...{ library, photos: [], change: 0, more: false },
    now: expect.any(Number),
  });
});

test('every kind of change gets a new number, and a deleted photo is reported', async () => {
  const [first, second] = await addMany(2);
  const { change } = await device.first();
  expect(change).toBe(2);
  expect((await device.changes(change)).photos).toEqual([]);

  await remove(first as string);
  const changes = await device.changes(change);
  expect(changes).toMatchObject({ photos: [[first]], change: 3, more: false });
  expect(changes.photos.map(isDeleted)).toEqual([true]);
  expect((await device.list()).map(([id]) => id)).toEqual([second]);
  expect((await device.request(`/api/photos/${first}`)).status).toBe(404);
});

test('the newest photo comes first', async () => {
  const [old] = await addMany(1, { capturedAt: EVENING - 1000 });
  const [recent] = await addMany(1, { capturedAt: EVENING + 1 });
  const [middle] = await addMany(1);
  expect((await device.list()).map(([id]) => id)).toEqual([recent, middle, old]);
});

test('nothing is lost when changes land while the list is read in batches', async () => {
  // Three batches: 500, 2500 and the rest. Many have the same time.
  const { photos, files } = createFakeLibrary({ photos: 3100 });
  for (const photo of photos.slice(1000, 1400)) photo.takenAt = photos[1000]!.takenAt;
  await fillLibrary({ photos, files, months: [] });
  const seen = new Map<string, PhotoRow>();
  const keep = (rows: PhotoRow[]) => rows.forEach((row) => seen.set(row[0], row));

  const first = await device.first();
  keep(first.photos);
  // Now one appears at the top, one behind, one goes and one moves to the top,
  // where this reader has already been.
  const added = [
    ...(await addMany(1, { capturedAt: EVENING + 9e9 })),
    ...(await addMany(1, { capturedAt: Date.UTC(2001, 0) })),
  ];
  const second = await device.more(first.next as string);
  keep(second.photos);
  const [gone, moved] = [seen.keys().next().value as string, photos[0]!.id];
  await remove(gone);
  await env.DB.batch([
    env.DB.prepare('UPDATE library SET last_change = last_change + 1'),
    env.DB.prepare(
      'UPDATE photos SET taken_at = ?, change = (SELECT last_change FROM library) WHERE id = ?',
    ).bind(EVENING + 9e9, moved),
  ]);
  const third = await device.more(second.next as string);
  keep(third.photos);
  expect(third.next).toBe(null);
  expect(seen.has(moved)).toBe(false);

  const changes = await device.changes(first.change);
  for (const row of changes.photos) {
    if (isDeleted(row)) seen.delete(row[0]);
    else seen.set(row[0], row);
  }
  const { results } = await env.DB.prepare('SELECT id FROM photos WHERE deleted = 0').all<{
    id: string;
  }>();
  expect([...seen.keys()].toSorted()).toEqual(results.map(({ id }) => id).toSorted());
  expect(results).toHaveLength(3101);
  expect(seen.has(added[0] as string) && seen.has(added[1] as string)).toBe(true);
});

test('changes in small steps contain everything while others keep writing', async () => {
  const initial = await addMany(20);
  const { library } = await device.first();
  const seen = new Set<string>();
  let after = 0;
  let more = true;
  let rounds = 0;
  const writing: Promise<unknown>[] = [];
  while (more) {
    const step = await tryListChanges(env.DB, { after: String(after), library, limit: 3 });
    if (!step.ok) throw step.error;
    const { photos, change, more: goesOn } = JSON.parse(step.value) as Changes;
    expect(change).toBeGreaterThan(after);
    for (const [id] of photos) seen.add(id);
    [after, more] = [change, goesOn];
    // Both a photo that this reader has not reached yet and new ones.
    if (rounds++ < 5) {
      writing.push(addMany(2));
      writing.push(
        env.DB.batch([
          env.DB.prepare('UPDATE library SET last_change = last_change + 1'),
          env.DB.prepare(
            'UPDATE photos SET change = (SELECT last_change FROM library) WHERE id = ?',
          ).bind(initial[19 - rounds]),
        ]),
      );
    }
  }
  await Promise.all(writing);
  for (const [id] of (await device.changes(after)).photos) seen.add(id);
  const { results } = await env.DB.prepare('SELECT id FROM photos').all<{ id: string }>();
  expect(results).toHaveLength(30);
  expect([...seen].toSorted()).toEqual(results.map(({ id }) => id).toSorted());
});

test('a list that is newer than the database has to start over', async () => {
  await addMany(1);
  const { library } = await device.first();
  const response = await device.request(changesPath(2, library));
  expect(response.status).toBe(409);
  expect(await codeOf(response)).toBe('LIST_OUTDATED');
  const id = `library=${library}`;
  for (const path of [
    'changes',
    'changes?after=1',
    `changes?${id}`,
    `changes?after=x&${id}`,
    `changes?after=-1&${id}`,
  ]) {
    expect((await device.request(`/api/photos/${path}`)).status).toBe(400);
  }
  expect((await device.request('/api/photos?before=x')).status).toBe(400);
});

test('after an old copy of the database is back, every list has to start over', async () => {
  await addMany(3);
  // What someone who restores the database does, see docs/deploy.md.
  const guide = env.DEPLOY_GUIDE.match(/UPDATE library SET [^"]+/)?.[0] as string;
  const before = await device.first();
  // The copy has two photos less, and the next import uses their numbers again.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM files'),
    env.DB.prepare('DELETE FROM imports'),
    env.DB.prepare('DELETE FROM photos WHERE change > 1'),
    env.DB.prepare('UPDATE library SET last_change = 1'),
    env.DB.prepare(guide),
  ]);
  await addMany(3);

  const response = await device.request(changesPath(before.change, before.library));
  expect(await codeOf(response)).toBe('LIST_OUTDATED');
  const after = await device.first();
  expect(after.photos).toHaveLength(4);
  expect(after.library).not.toBe(before.library);
  expect(after.change).toBeGreaterThan(before.change);
  expect(await device.changes(after.change)).toMatchObject({ library: after.library, photos: [] });
});

test('every batch of the list says which library it is from', async () => {
  const { photos, files } = createFakeLibrary({ photos: 501 });
  await fillLibrary({ photos, files, months: [] });
  const { library, next } = await device.first();
  expect(await device.more(next as string)).toMatchObject({ library, next: null });
});

test('at the end, all lists are at the same number, also when no photo got it', async () => {
  const { file } = await createFile();
  await device.add([file]);
  // Another import of the same file only says that the photo was in it.
  await device.add([file]);
  const { change, library } = await device.first();
  const trash = await read<FirstTrashBatch>(await device.request('/api/trash'));
  expect(trash.change).toBe(change);
  for (const list of ['photos', 'trash']) {
    for (const after of [0, change]) {
      const path = `/api/${list}/changes?after=${after}&library=${library}`;
      const answer = await read<Changes>(await device.request(path));
      expect(answer).toMatchObject({ change, more: false });
    }
  }
});
