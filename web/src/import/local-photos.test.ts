import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maySeePhotos } from '../cloud/api.ts';
import { areEqual, localPhotosOf } from './local-photos.ts';
import { Device, EVENING } from './testing/device.ts';

const show = ({ files, images }: Device, settled: string[] = []) =>
  localPhotosOf([...files.values()], images, new Set(settled));
const picture = (text: string) => ({ thumbnail: new Blob([text]), preview: new Blob([text]) });

test('a RAW that waits is shown as the photo of its JPEG, which is not backed up then', () => {
  const device = new Device();
  const jpeg = device.add('P1.JPG', 'photo', { stored: true, photoId: 'known' });
  device.add('P1.ORF', 'raw', { photo: jpeg.photo, joins: 'known' });
  const [photo, ...others] = show(device, [jpeg.id]);
  assert.equal(others.length, 0);
  assert.deepEqual([photo?.id, photo?.state, photo?.name], ['known', 'waiting', 'P1.ORF']);
});

test('a photo stays here until the list of the library has it', () => {
  const device = new Device();
  const { id } = device.add('P1.JPG', 'photo', { stored: true, photoId: 'known' });
  assert.deepEqual(
    show(device).map(({ id }) => id),
    ['known'],
  );
  assert.deepEqual(show(device, [id]), []);
});

test('the file with a picture decides how the photo looks', async () => {
  const device = new Device();
  const raw = device.add('P1.ORF', 'raw', { displayable: false });
  const jpeg = device.add('P1.JPG', 'photo', { photo: raw.photo });
  device.images.set(jpeg.id, picture('jpeg'));
  const [photo] = show(device);
  assert.equal(await photo?.thumbnail?.text(), 'jpeg');
  assert.deepEqual([photo?.name, photo?.displayable], ['P1.JPG', true]);
  device.change({ put: [{ ...raw, failure: 'UPLOAD_CORRUPT' }] });
  assert.equal(show(device)[0]?.state, 'failed');
});

test('without a capture time, the local time of the file counts', () => {
  const device = new Device();
  device.add('scan.jpg', 'photo', { capturedAt: null, modifiedAt: EVENING, modifiedOffset: 480 });
  assert.equal(show(device)[0]?.takenAt, EVENING + 8 * 3_600_000);
});

test('the grid only hears about it when something has changed', () => {
  const device = new Device();
  const file = device.add('P1.JPG', 'photo');
  const before = show(device);
  assert.equal(areEqual(before, show(device)), true);
  device.images.set(file.id, picture('jpeg'));
  assert.equal(areEqual(before, show(device)), false);
  assert.equal(areEqual(before, []), false);
});

test('after a logout nobody sees the photos, but with an expired login they stay', () => {
  assert.equal(maySeePhotos('logged-in', false), true);
  assert.equal(maySeePhotos('login', true), true);
  assert.equal(maySeePhotos(null, true), true);
  // The logout has removed the list.
  assert.equal(maySeePhotos('login', false), false);
  assert.equal(maySeePhotos('setup', true), false);
});

test('a RAW does not decide how a photo looks that the library has already', async () => {
  const device = new Device();
  const raw = device.add('P1.ORF', 'raw', { joins: 'known' });
  device.images.set(raw.id, picture('raw'));
  assert.equal(show(device)[0]?.thumbnail, null);
  // A JPEG does, and so does a RAW that nobody has a photo of.
  const jpeg = device.add('P1.JPG', 'photo', { joins: 'known' });
  device.images.set(jpeg.id, picture('jpeg'));
  assert.equal(await show(device)[0]?.thumbnail?.text(), 'jpeg');
  device.files.delete(jpeg.id);
  device.change({ put: [{ ...raw, joins: null }] });
  assert.equal(await show(device)[0]?.thumbnail?.text(), 'raw');
});
