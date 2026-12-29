import { env } from 'cloudflare:workers';
import { beforeEach, expect, test } from 'vitest';
import {
  type EditsBatch,
  editsPath,
  MAX_STEPS,
  type SendEdits,
  type StoredEdits,
} from '../../shared/edits.ts';
import type { FileKind } from '../../shared/library.ts';
import { createLoggedIn } from './client.ts';
import { codeOf, createDevice, createFile, type Device, read } from './photos.ts';

let device: Device;
let hash: string;
let photo: string;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
  const { file } = await createFile({ name: 'a.dng', kind: 'raw' });
  await device.add([file]);
  ({ hash, photoId: photo } = file);
});

const NOON = Date.UTC(2026, 11, 28, 4);
const step = (id: string, more: object = {}) => ({ id, name: `step ${id}`, ...more });
/** A write with these steps, all of them new. */
const edits = (ids: string, change: Partial<SendEdits> = {}): SendEdits => ({
  ...{ write: crypto.randomUUID(), after: null, keep: 0, ids: ids.split('') },
  ...{ steps: ids.split('').map((id) => step(id)), current: ids.length - 1, editedAt: NOON },
  ...change,
});
const put = (body: unknown, file = hash) =>
  device.request(editsPath(file), {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
const stage = (steps: unknown) => device.post(`${editsPath(hash)}/steps`, { steps });
const store = async (body: SendEdits) => read<StoredEdits>(await put(body));
const get = async (from = 0) =>
  read<EditsBatch>(await device.request(`${editsPath(hash)}?from=${from}`));
const idsOf = ({ steps }: EditsBatch) => steps.map((step) => (step as { id: string }).id).join('');

test('nobody has edited a new photo', async () => {
  const nothing = {
    library: expect.any(String),
    revision: 0,
    write: null,
    current: 0,
    editedAt: 0,
    pictured: null,
    steps: [],
    more: false,
  };
  expect(await get()).toEqual(nothing);
  expect((await device.photo(photo)).edits).toBeNull();
});

test('steps are added at the end, and the photo gets a new change number', async () => {
  const first = edits('oab', { current: 1 });
  expect(await store(first)).toMatchObject({ revision: 1 });
  const { change } = await device.first();
  const second = edits('c', { after: first.write, keep: 2, current: 2 });
  expect(await store(second)).toMatchObject({ revision: 2 });
  const { steps, ...rest } = await get();
  expect(steps).toEqual([step('o'), step('a'), step('c')]);
  expect(rest).toEqual({
    ...{
      library: expect.any(String),
      revision: 2,
      write: second.write,
      current: 2,
      editedAt: NOON,
      pictured: null,
      more: false,
    },
  });
  expect((await device.photo(photo)).edits).toEqual({
    ...{ file: hash, revision: 2, current: 2 },
    isShown: false,
  });
  expect((await device.changes(change)).photos.map(([id]) => id)).toEqual([photo]);
});

test('only the position changes when a step is undone', async () => {
  const first = edits('oab');
  await store(first);
  await store(edits('', { after: first.write, keep: 3, current: 1 }));
  const now = await get();
  expect([idsOf(now), now.current]).toEqual(['oab', 1]);
});

test('the same request again changes nothing', async () => {
  const first = edits('oa');
  await store(first);
  const { change } = await device.first();
  expect(await store(first)).toMatchObject({ revision: 1 });
  expect(idsOf(await get())).toBe('oa');
  expect((await device.first()).change).toBe(change);
  const second = edits('b', { after: first.write, keep: 2, current: 2 });
  const answers = await Promise.all([store(second), store(second)]);
  expect(answers.map(({ revision }) => revision)).toEqual([2, 2]);
  expect(idsOf(await get())).toBe('oab');
});

test('a device that does not know the last write changes nothing', async () => {
  const first = edits('oa');
  await store(first);
  const { change } = await device.first();
  for (const after of [null, crypto.randomUUID()]) {
    const response = await put(edits('ox', { after }));
    expect([response.status, await codeOf(response)]).toEqual([409, 'EDITS_CONFLICT']);
  }
  expect(idsOf(await get())).toBe('oa');
  expect((await device.first()).change).toBe(change);
  // Of two at the same moment, one wins.
  const both = await Promise.all(
    ['b', 'c'].map((id) => put(edits(id, { after: first.write, keep: 2, current: 2 }))),
  );
  expect(both.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([200, 409]);
  expect(await get()).toMatchObject({ revision: 2, current: 2 });
});

test('a merge only sends what the cloud does not have', async () => {
  const theirs = edits('oxy');
  await store(theirs);
  const ids = 'abxy'.split('');
  const steps = [step('a'), step('b')];
  await store(edits('', { after: theirs.write, keep: 1, ids, steps, current: 4 }));
  const now = await get();
  expect([idsOf(now), now.steps[3]]).toEqual(['oabxy', step('x')]);
  const rows = await env.DB.prepare('SELECT count(*) AS n FROM edit_steps').first<{ n: number }>();
  expect(rows?.n).toBe(5);
});

test('a missing step stops the whole write', async () => {
  const first = edits('oa');
  await store(first);
  const wrong: Partial<SendEdits>[] = [
    { keep: 2, ids: ['b', 'c'], steps: [step('b')], current: 3 },
    // More than there are.
    { keep: 3, ids: ['b'], steps: [step('b')], current: 3 },
    // The same step twice.
    { keep: 2, ids: ['b', 'b'], steps: [step('b')], current: 3 },
    { keep: 2, ids: ['o'], steps: [], current: 2 },
  ];
  for (const change of wrong) {
    const response = await put(edits('', { after: first.write, ...change }));
    expect([response.status, await codeOf(response)]).toEqual([409, 'EDITS_INCOMPLETE']);
  }
  const now = await get();
  expect([idsOf(now), now.revision]).toEqual(['oa', 1]);
});

test('steps can go ahead, and count when the write comes', async () => {
  await read(await stage([step('o'), step('a')]));
  await read(await stage([step('a'), step('b')]));
  expect(await get()).toMatchObject({ revision: 0, write: null, steps: [] });
  expect((await device.photo(photo)).edits).toBeNull();
  const first = edits('oabc', { steps: [step('c')] });
  expect(await store(first)).toMatchObject({ revision: 1 });
  expect(idsOf(await get())).toBe('oabc');
  // Another write takes away what came early and was not part of it.
  await read(await stage([step('z')]));
  await store(edits('d', { after: first.write, keep: 4, current: 4 }));
  const rows = await env.DB.prepare('SELECT id FROM edit_steps ORDER BY id').all<{ id: string }>();
  expect(rows.results.map(({ id }) => id).join('')).toBe('abcdo');
});

test('what the Worker does not know comes back as it was', async () => {
  const unknown = {
    params: { version: 7, grain: [0.1, { deep: null }], 名稱: '光' },
    'new field': 1,
  };
  await store(edits('o', { steps: [step('o', unknown)] }));
  expect((await get()).steps).toEqual([step('o', unknown)]);
});

test('many large steps come in several answers', async () => {
  const large = 'oabcd'.split('').map((id) => step(id, { params: '光'.repeat(150_000) }));
  for (const one of large) await read(await stage([one]));
  await store(edits('oabcd', { steps: [] }));
  const steps: unknown[] = [];
  let answers = 0;
  for (let more = true; more; answers++) {
    const batch = await get(steps.length);
    steps.push(...batch.steps);
    ({ more } = batch);
  }
  expect(steps).toEqual(large);
  expect(answers).toBe(2);
});

/** Another file of the same photo. */
async function addFile(name: string, kind: FileKind): Promise<string> {
  const { file } = await createFile({ name, kind });
  const [added] = await device.add([file]);
  expect(added?.photoId).toBe(photo);
  return file.hash;
}

test('every file of a photo has steps of its own, also a second RAW', async () => {
  const first = edits('oa');
  await store(first);
  const others = [await addFile('a.jpg', 'jpeg'), await addFile('a.orf', 'raw')];
  for (const [i, other] of others.entries()) {
    const readOther = async () => read<EditsBatch>(await device.request(editsPath(other)));
    expect(await readOther()).toMatchObject({ revision: 0, write: null, steps: [] });
    // Both begin with a step of the same id, but not with the same one.
    const theirs = edits('ox', { editedAt: NOON + 1 + i });
    theirs.steps = [step('o', { sharpen: 40 }), step('x')];
    await read<StoredEdits>(await put(theirs, other));
    const batch = await readOther();
    expect([batch.revision, batch.write, batch.steps]).toEqual([1, theirs.write, theirs.steps]);
  }
  // Nothing has happened to the first one, and it goes on where it was.
  expect(await get()).toMatchObject({ revision: 1, write: first.write });
  expect((await get()).steps).toEqual([step('o'), step('a')]);
  expect(await store(edits('b', { after: first.write, keep: 2, current: 2 }))).toMatchObject({
    revision: 2,
  });
  const { edits: last, files } = await device.photo(photo);
  expect(last).toEqual({ file: others[1], revision: 1, current: 1, isShown: false });
  expect(files.map(({ name, edits }) => [name, edits])).toEqual([
    ['a.dng', { revision: 2, current: 2, editedAt: NOON, look: null }],
    ['a.jpg', { revision: 1, current: 1, editedAt: NOON + 1, look: null }],
    ['a.orf', { revision: 1, current: 1, editedAt: NOON + 2, look: null }],
  ]);
});

test('steps that came early for one file are none of the other', async () => {
  const image = await addFile('a.jpg', 'jpeg');
  await stage([step('o', { sharpen: 40 }), step('a')]);
  await read<StoredEdits>(await put(edits('ob'), image));
  const answer = await device.photo(photo);
  expect(answer.edits?.file).toBe(image);
  expect(answer.files.map(({ name, edits }) => [name, edits?.revision])).toEqual([
    ['a.dng', undefined],
    ['a.jpg', 1],
  ]);
  await store(edits('oa', { steps: [] }));
  expect((await get()).steps).toEqual([step('o', { sharpen: 40 }), step('a')]);
});

test('a file that is not in the library has no steps', async () => {
  const other = 'f'.repeat(64);
  const responses = [
    await put(edits('oa'), other),
    await device.request(editsPath(other)),
    await device.post(`${editsPath(other)}/steps`, { steps: [] }),
    await device.request(editsPath('nonsense')),
  ];
  for (const response of responses) {
    expect([response.status, await codeOf(response)]).toEqual([404, 'FILE_UNKNOWN']);
  }
});

test('incomplete requests are refused', async () => {
  const wrong: unknown[] = [
    ...[undefined, [], edits('')],
    ...[edits('oa', { write: 'x' }), edits('oa', { after: 'x' })],
    ...[edits('oa', { current: 2 }), edits('oa', { current: -1 }), edits('oa', { current: 0.5 })],
    ...[edits('oa', { keep: -1 }), edits('oa', { keep: MAX_STEPS })],
    ...[edits('oa', { ids: ['o', 'a b'] }), edits('oa', { editedAt: Number.NaN })],
    { ...edits('oa'), steps: [{ name: 'without an id' }] },
    { ...edits('oa'), steps: [null] },
  ];
  for (const body of wrong) {
    const response = await put(body);
    expect([response.status, await codeOf(response)]).toEqual([400, 'REQUEST_INVALID']);
  }
  expect((await stage({})).status).toBe(400);
  expect((await device.request(`${editsPath(hash)}?from=x`)).status).toBe(400);
  const large = edits('o', { steps: [step('o', { params: 'x'.repeat(1024 * 1024) })] });
  expect((await put(large)).status).toBe(413);
  expect((await get()).revision).toBe(0);
});

test('the steps go away with the photo', async () => {
  await store(edits('oab'));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM files WHERE photo_id = ?').bind(photo),
    env.DB.prepare('UPDATE photos SET deleted = 1 WHERE id = ?').bind(photo),
  ]);
  const left = await env.DB.prepare(
    'SELECT (SELECT count(*) FROM edits) + (SELECT count(*) FROM edit_steps) AS n',
  ).first<{ n: number }>();
  expect(left?.n).toBe(0);
});

test('steps of a write that the device knows are not sent again', async () => {
  const first = edits('oab');
  await store(first);
  const ask = async (known: string) =>
    read<EditsBatch>(await device.request(`${editsPath(hash)}?from=0&known=${known}`));
  expect(await ask(`,${first.write}`)).toMatchObject({
    write: first.write,
    steps: [],
    more: false,
  });
  expect((await ask(crypto.randomUUID())).steps).toHaveLength(3);
});
