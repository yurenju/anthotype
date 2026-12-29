import { beforeEach, expect, test } from 'vitest';
import { previewPath, type StoredImage, thumbnailPath } from '../../shared/library.ts';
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
