import { env } from 'cloudflare:workers';
import { beforeEach, expect, test } from 'vitest';
import { editsPath, type SendEdits, type StoredEdits } from '../../shared/edits.ts';
import {
  filePreviewPath,
  previewPath,
  type StoredImage,
  thumbnailPath,
} from '../../shared/library.ts';
import { createLoggedIn } from './client.ts';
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

const ORIGINAL = createContent(9000, 1);
let device: Device;
let hash: string;
let photo: string;
/** Of the original. */
let before: { thumbnail: string; preview: string };
let last: string | null;

const put = (path: string, image: Uint8Array, type = 'image/webp') =>
  device.send('PUT', path, image, type);
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
  const { file } = await createFile({ name: 'a.dng', kind: 'raw' });
  await device.add([file]);
  ({ hash, photoId: photo } = file);
  const [path, query] = [`/api/photos/${photo}`, `hash=${await sha256(ORIGINAL)}`];
  const thumbnail = await put(`${path}/thumbnail?${query}&ratio=1.5&color=1`, ORIGINAL);
  const preview = await put(`${path}/preview?${query}`, ORIGINAL);
  before = {
    thumbnail: (await read<StoredImage>(thumbnail)).image,
    preview: (await read<StoredImage>(preview)).image,
  };
  last = null;
});

/** These are all steps now. */
async function store(
  ids: string,
  current = ids.length - 1,
  editedAt = EVENING,
): Promise<StoredEdits> {
  const write = crypto.randomUUID();
  const body: SendEdits = {
    ...{ write, after: last, keep: 0, ids: ids.split(''), current, editedAt },
    steps: ids.split('').map((id) => ({ id })),
  };
  const response = await device.request(editsPath(hash), {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
  last = write;
  return read<StoredEdits>(response);
}
const sendPreview = async (image: Uint8Array) =>
  read<StoredImage>(await put(`${editsPath(hash)}/preview?hash=${await sha256(image)}`, image));
const sendThumbnail = async (step: string, image: Uint8Array, preview: string, more = '') =>
  put(
    `${editsPath(hash)}/thumbnail?hash=${await sha256(image)}&ratio=0.8&color=255&step=${step}&preview=${preview}${more}`,
    image,
    'image/jpeg',
  );
/** How the photo looks at this step. */
async function show(step: string, seed: number): Promise<Response> {
  const { image } = await sendPreview(createContent(20_000, seed));
  return sendThumbnail(step, createContent(5000, seed), image);
}
const showOriginal = (step: string) =>
  device.request(`${editsPath(hash)}/pictures?step=${step}`, { method: 'DELETE' });
const nameOf = async (size: number, seed: number) =>
  (await sha256(createContent(size, seed))).slice(0, 8);
const inList = async () => (await device.list()).find(([id]) => id === photo);
const originalRow = () => [photo, EVENING, 1500, 1, before.thumbnail, 1];
const statusOf = async (path: string) => (await device.request(path)).status;

test('a device that sends steps hears which one the library shows', async () => {
  expect(await store('oa')).toMatchObject({ revision: 1, pictured: null });
  await read(await show('a', 2));
  expect(await store('oab')).toMatchObject({ revision: 2, pictured: 'a' });
});

test('the library shows the edits, and the images of the original stay', async () => {
  await store('oa');
  expect(await inList()).toEqual(originalRow());
  const { change } = await device.first();
  // Both images come at once: nobody hears of the preview alone.
  const { image: preview } = await sendPreview(createContent(20_000, 2));
  expect((await device.first()).change).toBe(change);
  expect(await device.photo(photo)).toMatchObject({ ...before, edits: { isShown: false } });
  await read(await sendThumbnail('a', createContent(5000, 2), preview));

  const thumbnail = await nameOf(5000, 2);
  const row = [photo, EVENING, 800, 255, thumbnail, 1 + 4];
  expect((await device.changes(change)).photos).toEqual([row]);
  expect(await inList()).toEqual(row);
  expect(await device.photo(photo)).toMatchObject({
    ...{ ratio: 0.8, thumbnail, preview },
    edits: { current: 1, isShown: true },
  });
  const response = await device.request(thumbnailPath(photo, thumbnail));
  expect(response.headers.get('content-type')).toBe('image/jpeg');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(createContent(5000, 2));
  expect(await statusOf(previewPath(photo, preview))).toBe(200);
  expect(await statusOf(thumbnailPath(photo, before.thumbnail))).toBe(200);
  expect(await statusOf(previewPath(photo, before.preview))).toBe(200);
});

test('until the next picture comes, the last one stays', async () => {
  await store('oa');
  await read(await show('a', 2));
  const row = await inList();
  await store('oab');
  expect(await inList()).toEqual(row);
  expect(await read(await device.request(editsPath(hash)))).toMatchObject({ pictured: 'a' });
});

test('a picture that comes late does not replace a newer one', async () => {
  await store('oa');
  await store('oab');
  await read(await show('b', 3));
  const { change } = await device.first();
  const row = await inList();
  const late = await show('a', 2);
  expect([late.status, await codeOf(late)]).toEqual([409, 'EDITS_CONFLICT']);
  expect(await codeOf(await showOriginal('a'))).toBe('EDITS_CONFLICT');
  expect(await inList()).toEqual(row);
  expect((await device.first()).change).toBe(change);
  // Nobody is ever going to show it.
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 2)))).toBe(404);
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 3)))).toBe(200);
});

test('a reset brings the images of the original back', async () => {
  await store('oa');
  await read(await show('a', 2));
  await store('oar');
  await read(await showOriginal('r'));
  expect(await inList()).toEqual(originalRow());
  expect(await device.photo(photo)).toMatchObject({
    ...{ ...before, ratio: 1.5 },
    edits: { current: 2, isShown: false },
  });
  expect(await read(await device.request(editsPath(hash)))).toMatchObject({ pictured: 'r' });
});

test('at the opened photo, it is the original at once', async () => {
  await store('oa');
  await read(await show('a', 2));
  await store('oa', 0);
  expect(await inList()).toEqual(originalRow());
  expect((await device.photo(photo)).preview).toBe(before.preview);
  await store('oa', 1);
  expect((await inList())?.[2]).toBe(800);
});

test('a preview that nobody shows anymore goes away, but never the one of the original', async () => {
  await store('oa');
  await read(await show('a', 2));
  await store('oab');
  // The edit makes no difference that anyone can see.
  const { image } = await sendPreview(ORIGINAL);
  await read(await sendThumbnail('b', ORIGINAL, image));
  expect(image).toBe(before.preview);
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 2)))).toBe(404);
  // Lists on other devices still have the old thumbnail.
  expect(await statusOf(thumbnailPath(photo, await nameOf(5000, 2)))).toBe(200);
  await store('oabc');
  await read(await show('c', 3));
  // The answer got lost.
  await read(await show('c', 3));
  expect(await statusOf(previewPath(photo, before.preview))).toBe(200);
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 3)))).toBe(200);
});

test('wrong pictures are refused', async () => {
  await store('oa');
  const image = createContent(5000, 2);
  const query = `hash=${await sha256(image)}&ratio=0.8&color=255&step=a&preview=00112233`;
  const path = `${editsPath(hash)}/thumbnail`;
  const other = editsPath('f'.repeat(64));
  const refused: [Promise<Response>, string][] = [
    [put(`${path}?${query.replace('step=a', '')}`, image), 'REQUEST_INVALID'],
    [put(`${path}?${query.replace('00112233', '../x')}`, image), 'REQUEST_INVALID'],
    [put(`${path}?${query.replace('ratio=0.8', '')}`, image), 'REQUEST_INVALID'],
    [put(`${path}?${query}`, image, 'text/html'), 'REQUEST_INVALID'],
    [put(`${path}?${query}`, createContent(5000, 3)), 'UPLOAD_CORRUPT'],
    [put(`${path}?${query}`, createContent(600_000)), 'REQUEST_TOO_LARGE'],
    [put(`${editsPath(hash)}/preview`, image), 'REQUEST_INVALID'],
    [showOriginal(''), 'REQUEST_INVALID'],
    [put(`${other}/thumbnail?${query}`, image), 'FILE_UNKNOWN'],
    [put(`${other}/preview?${query}`, image), 'FILE_UNKNOWN'],
    [device.request(`${other}/pictures?step=a`, { method: 'DELETE' }), 'FILE_UNKNOWN'],
  ];
  for (const [response, code] of refused) expect(await codeOf(await response)).toBe(code);
  expect(await inList()).toEqual(originalRow());
});

test('a RAW that only the editor can draw has a thumbnail from then on', async () => {
  await env.DB.prepare('UPDATE photos SET thumbnail = NULL, displayable = 0').run();
  await store('oa');
  expect(await inList()).toEqual([photo, EVENING, 1500, 1, null, 1 + 2, 'a.dng']);
  await read(await show('a', 2));
  expect((await inList())?.[5]).toBe(1 + 4);
});

// -- Several files of one photo --

/** From now on, the helpers above are about another file of the photo. */
async function addJpeg(): Promise<() => void> {
  const { file } = await createFile({ name: 'a.jpg', kind: 'jpeg' });
  const [added] = await device.add([file]);
  expect(added?.photoId).toBe(photo);
  const raw = { hash, last };
  const jpeg: typeof raw = { hash: file.hash, last: null };
  let now = jpeg;
  ({ hash, last } = now);
  return () => {
    now.last = last;
    now = now === jpeg ? raw : jpeg;
    ({ hash, last } = now);
  };
}
/** What the list, the changes and the photo itself say, which has to be the same. */
async function shown(change: number): Promise<string | null | undefined> {
  const row = await inList();
  expect((await device.changes(change)).photos).toEqual([row]);
  const { thumbnail, preview, ratio, edits } = await device.photo(photo);
  expect([thumbnail, ratio]).toEqual([row?.[4], (row?.[2] ?? 0) / 1000]);
  if (preview) expect(await statusOf(previewPath(photo, preview))).toBe(200);
  expect(edits?.isShown).toBe(((row?.[5] ?? 0) & 4) > 0);
  return thumbnail;
}

test('of several edited files, the library shows the one that was edited last', async () => {
  await store('oa', 1, 2000);
  await read(await show('a', 2));
  const other = await addJpeg();
  await store('ob', 1, 1000);
  let { change } = await device.first();
  // It was edited earlier, on a device without a network, and only arrives now.
  await read(await show('b', 3));
  expect(await shown(change)).toBe(await nameOf(5000, 2));
  ({ change } = await device.first());
  await store('obc', 2, 3000);
  await read(await show('c', 4));
  expect(await shown(change)).toBe(await nameOf(5000, 4));
  expect((await device.photo(photo)).edits).toMatchObject({ file: hash, revision: 2 });
  // Both looks are there, and so is the original.
  const { files, originalThumbnail } = await device.photo(photo);
  expect(originalThumbnail).toBe(before.thumbnail);
  expect(files.map(({ name, edits }) => [name, edits?.look?.thumbnail])).toEqual([
    ['a.dng', await nameOf(5000, 2)],
    ['a.jpg', await nameOf(5000, 4)],
  ]);
  expect(files[0]?.edits?.look).toEqual({
    ...{ thumbnail: await nameOf(5000, 2), preview: await nameOf(20_000, 2) },
    ...{ ratio: 0.8, color: 255 },
  });

  // The last one looks like the original again: first a reset, then a step back.
  ({ change } = await device.first());
  await store('obcr', 3, 4000);
  await read(await showOriginal('r'));
  expect(await shown(change)).toBe(await nameOf(5000, 2));
  expect((await device.photo(photo)).edits?.isShown).toBe(true);
  ({ change } = await device.first());
  other();
  await store('oa', 0, 5000);
  expect(await shown(change)).toBe(before.thumbnail);
  expect(await inList()).toEqual([...originalRow().slice(0, 5), 1]);
  // Forward again.
  ({ change } = await device.first());
  await store('oa', 1, 6000);
  expect(await shown(change)).toBe(await nameOf(5000, 2));
});

test('what an import has turned does not come before what someone has done', async () => {
  const turned = Date.UTC(2000, 0, 1);
  await store('oa', 1, turned);
  await read(await show('a', 2));
  expect((await inList())?.[4]).toBe(await nameOf(5000, 2));
  const other = await addJpeg();
  // Its first steps have arrived, but nobody has done anything with it yet.
  await device.request(`${editsPath(hash)}/steps`, {
    method: 'POST',
    body: JSON.stringify({ steps: [{ id: 'o' }] }),
  });
  expect((await inList())?.[4]).toBe(await nameOf(5000, 2));
  await store('ob', 1, turned + 1000);
  await read(await show('b', 3));
  expect((await inList())?.[4]).toBe(await nameOf(5000, 3));
  // Someone undoes it, and does not get the other one instead.
  await store('ob', 0, EVENING);
  expect(await inList()).toEqual([...originalRow().slice(0, 5), 1]);
  const jpeg = hash;
  expect((await device.photo(photo)).edits).toMatchObject({ file: jpeg, isShown: false });
  // The other one counts again once someone has edited it.
  other();
  await store('oac', 2, EVENING - 1);
  await read(await show('c', 4));
  expect((await inList())?.[4]).toBe(await nameOf(5000, 4));
});

test('a preview that another file still shows stays', async () => {
  await store('oa');
  await read(await show('a', 2));
  const other = await addJpeg();
  await store('ob');
  await read(await show('b', 2));
  await store('obc');
  await read(await show('c', 3));
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 2)))).toBe(200);
  other();
  await store('oad');
  await read(await showOriginal('d'));
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 2)))).toBe(404);
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 3)))).toBe(200);
});

test('a preview that shows another file without edits stays', async () => {
  await store('oa');
  await read(await show('a', 2));
  const jpg = await createFile({ name: 'a.jpg' });
  await device.add([jpg.file]);
  const image = createContent(20_000, 2);
  await read(await put(filePreviewPath(jpg.file.hash, await sha256(image)), image));
  await store('oab');
  await read(await show('b', 3));
  expect(await statusOf(previewPath(photo, await nameOf(20_000, 2)))).toBe(200);
});
