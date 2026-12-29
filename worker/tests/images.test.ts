import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, test } from 'vitest';
import {
  filePreviewPath,
  type Photo,
  previewPath,
  type StoredImage,
  thumbnailPath,
} from '../../shared/library.ts';
import { createClient, createLoggedIn } from './client.ts';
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

let device: Device;
let id: string;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
  const { file } = await createFile();
  await device.add([file]);
  id = file.photoId;
});

const sendThumbnail = async (image: Uint8Array, query = 'ratio=1.5&color=16711680') =>
  device.send(
    'PUT',
    `/api/photos/${id}/thumbnail?hash=${await sha256(image)}&${query}`,
    image,
    'image/webp',
  );

test('a thumbnail shows up in the list, can be cached forever and needs the login', async () => {
  const image = createContent(14_000);
  const { change, library } = await device.first();
  const { image: name } = await read<StoredImage>(await sendThumbnail(image));
  expect(await device.changes(change)).toEqual({
    library,
    photos: [[id, EVENING, 1500, 0xff0000, name, 1]],
    change: change + 1,
    more: false,
    now: expect.any(Number),
  });
  const path = thumbnailPath(id, name);
  const response = await device.request(path);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(image);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    'cache-control': 'private, max-age=31536000, immutable',
    'content-type': 'image/webp',
    'x-content-type-options': 'nosniff',
  });

  const stranger = await createClient().request(path);
  expect(stranger.status).toBe(401);
  expect(stranger.headers.get('cache-control')).toBe('no-store');

  // Again: nothing new for the others.
  await read(await sendThumbnail(image));
  expect((await device.first()).change).toBe(change + 1);
  // Another image has another address, and the old one still works.
  const { image: second } = await read<StoredImage>(await sendThumbnail(createContent(9000, 2)));
  expect(second).not.toBe(name);
  expect((await device.request(path)).status).toBe(200);
  expect((await device.photo(id)).thumbnail).toBe(second);
});

test('a preview may be a JPEG, and others hear about it although the list looks the same', async () => {
  const image = createContent(400_000);
  const { change, photos } = await device.first();
  const path = `/api/photos/${id}/preview?hash=${await sha256(image)}`;
  const { image: name } = await read<StoredImage>(
    await device.send('PUT', path, image, 'image/jpeg'),
  );
  // Another device may have the photo open.
  expect(await device.changes(change)).toMatchObject({ photos, change: change + 1 });
  // Again: nothing new.
  await read(await device.send('PUT', path, image, 'image/jpeg'));
  expect((await device.first()).change).toBe(change + 1);
  expect(await device.photo(id)).toMatchObject({ preview: name, thumbnail: null });
  const response = await device.request(previewPath(id, name));
  expect(response.headers.get('content-type')).toBe('image/jpeg');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(image);
});

test('wrong images are refused', async () => {
  const image = createContent(1000);
  const hash = await sha256(image);
  const put = async (path: string, content = image, type = 'image/webp') =>
    codeOf(await device.send('PUT', path, content, type));
  const query = `hash=${hash}&ratio=1.5&color=0`;
  const thumbnail = `/api/photos/${id}/thumbnail?${query}`;
  expect(await put(thumbnail, createContent(1000, 2))).toBe('UPLOAD_CORRUPT');
  expect(await put(thumbnail, image, 'text/html')).toBe('REQUEST_INVALID');
  expect(await put(thumbnail, createContent(600_000))).toBe('REQUEST_TOO_LARGE');
  expect(await put(`/api/photos/${id}/thumbnail?hash=${hash}`)).toBe('REQUEST_INVALID');
  expect(await put(`/api/photos/${crypto.randomUUID()}/thumbnail?${query}`)).toBe('NOT_FOUND');
  expect((await device.photo(id)).thumbnail).toBe(null);
  expect((await device.request(thumbnailPath(id, '00000000'))).status).toBe(404);
});

describe('a photo with a JPG and a RAW', () => {
  let raw: string;
  let jpg: string;
  beforeEach(async () => {
    const [first, second] = [
      await createFile({ name: 'PXL_1.jpg' }),
      await createFile({ name: 'PXL_1.dng', kind: 'raw' }),
    ];
    const [added] = await device.add([first.file, second.file]);
    id = added?.photoId ?? '';
    [jpg, raw] = [first.file.hash, second.file.hash];
  });
  const sendPreview = async (hash: string, image: Uint8Array) =>
    device.send('PUT', filePreviewPath(hash, await sha256(image)), image, 'image/webp');
  const sendImported = async (image: Uint8Array, file?: string) =>
    device.send(
      'PUT',
      `/api/photos/${id}/preview?hash=${await sha256(image)}${file ? `&file=${file}` : ''}`,
      image,
      'image/webp',
    );
  const previewsOf = ({ files }: Photo) =>
    Object.fromEntries(files.map(({ hash, preview }) => [hash === jpg ? 'jpg' : 'raw', preview]));

  test('knows which file the preview of the import shows', async () => {
    const { image: ofRaw } = await read<StoredImage>(
      await sendImported(createContent(900, 1), raw),
    );
    expect(previewsOf(await device.photo(id))).toEqual({ jpg: null, raw: ofRaw });
    // The one of the camera takes its place, and the RAW keeps its own.
    const { image: ofJpg } = await read<StoredImage>(
      await sendImported(createContent(900, 2), jpg),
    );
    const photo = await device.photo(id);
    expect(photo).toMatchObject({ preview: ofJpg, originalPreview: ofJpg });
    expect(previewsOf(photo)).toEqual({ jpg: ofJpg, raw: ofRaw });
    const { change } = await device.first();
    await read(await sendImported(createContent(900, 2), jpg));
    expect((await device.first()).change).toBe(change);
    // An older page does not say it, and nobody guesses.
    await read(await sendImported(createContent(900, 3)));
    expect(previewsOf(await device.photo(id))).toEqual({ jpg: ofJpg, raw: ofRaw });
    // A file of another photo stays as it is.
    const other = await createFile({ name: 'other.jpg', capturedAt: EVENING + 60_000 });
    const [added] = await device.add([other.file]);
    await read(await sendImported(createContent(900, 4), other.file.hash));
    expect((await device.photo(added?.photoId ?? '')).files[0]?.preview).toBe(null);
  });

  test('gets one for the other file, and the library stays as it was', async () => {
    const { image: ofJpg } = await read<StoredImage>(
      await sendImported(createContent(900, 1), jpg),
    );
    const { photos, change } = await device.first();
    const image = createContent(900, 2);
    const { image: name } = await read<StoredImage>(await sendPreview(raw, image));
    // Whoever has the photo open hears of it.
    const row = photos.find(([other]) => other === id);
    expect(await device.changes(change)).toMatchObject({ photos: [row], change: change + 1 });
    const photo = await device.photo(id);
    expect(photo.preview).toBe(ofJpg);
    expect(previewsOf(photo)).toEqual({ jpg: ofJpg, raw: name });
    const response = await device.request(previewPath(id, name));
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(image);

    // Two devices may make one at the same time. The first one stays, and nothing else.
    const late = await read<StoredImage>(await sendPreview(raw, createContent(900, 3)));
    expect(late.image).toBe(name);
    const { objects } = await env.FILES.list({ prefix: 'previews/' });
    expect(objects.map(({ key }) => key).toSorted()).toEqual(
      [ofJpg, name].map((name) => `previews/${id}/${name}`).toSorted(),
    );
    // Also when it looks like one that is in use.
    await read(await sendPreview(raw, createContent(900, 1)));
    expect((await device.request(previewPath(id, ofJpg))).status).toBe(200);
    expect((await device.first()).change).toBe(change + 1);
  });

  test('takes no wrong ones', async () => {
    const image = createContent(900);
    expect(await codeOf(await sendPreview('0'.repeat(64), image))).toBe('FILE_UNKNOWN');
    const path = filePreviewPath(raw, await sha256(image));
    const send = async (content: Uint8Array, type: string) =>
      codeOf(await device.send('PUT', path, content, type));
    expect(await send(createContent(900, 2), 'image/webp')).toBe('UPLOAD_CORRUPT');
    expect(await send(image, 'text/html')).toBe('REQUEST_INVALID');
    expect(previewsOf(await device.photo(id))).toEqual({ jpg: null, raw: null });
  });
});
