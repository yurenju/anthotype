import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, test } from 'vitest';
import type { CheckedFiles, NewFile } from '../../shared/library.ts';
import { createLoggedIn } from './client.ts';
import { codeOf, createDevice, createFile, type Device, EVENING, read } from './photos.ts';

let device: Device;
beforeEach(async () => {
  device = createDevice(await createLoggedIn());
});

const jpg = (more: Partial<NewFile> = {}) =>
  createFile({ name: 'PXL_1.RAW-01.COVER.jpg', ...more });
const dng = (more: Partial<NewFile> = {}) =>
  createFile({ name: 'PXL_1.RAW-02.ORIGINAL.dng', kind: 'raw', ...more });

describe('files of the same photo', () => {
  test.each([
    ['JPG first', [jpg, dng]],
    ['DNG first', [dng, jpg]],
  ])('become one photo in separate imports, %s', async (_, [makeFirst, makeSecond]) => {
    const { file: first } = await makeFirst!();
    const { file: second } = await makeSecond!();
    const [one] = await device.add([first]);
    const [two] = await device.add([second]);
    expect(one).toMatchObject({ hash: first.hash, photoId: first.photoId, stored: false });
    // Not the id that was sent, but the one of the photo that was there.
    expect(two).toMatchObject({ hash: second.hash, photoId: first.photoId, stored: false });
    expect(await device.list()).toHaveLength(1);
    const photo = await device.photo(first.photoId);
    expect(photo.files.map(({ name }) => name)).toEqual([
      'PXL_1.RAW-01.COVER.jpg',
      'PXL_1.RAW-02.ORIGINAL.dng',
    ]);
  });

  test('become one photo in one request and with two devices at once', async () => {
    const files = await Promise.all([jpg(), dng()]);
    const answers = await device.add(files.map(({ file }) => file));
    expect(new Set(answers.map(({ photoId }) => photoId)).size).toBe(1);

    const later = { capturedAt: EVENING + 60_000 };
    const [a, b] = await Promise.all([jpg(later), dng(later)]);
    const [[one], [two]] = await Promise.all([device.add([a.file]), device.add([b.file])]);
    expect(one?.photoId).toBe(two?.photoId);
    expect(await device.list()).toHaveLength(2);
  });

  test('stay apart when the capture time differs, also in one import', async () => {
    const [a, b] = await Promise.all([jpg(), jpg({ capturedAt: EVENING + 60_000 })]);
    await device.add([a.file, b.file]);
    expect(await device.list()).toHaveLength(2);
  });

  test('without a capture time belong together only in one import', async () => {
    const [scan, preview, other] = await Promise.all([
      createFile({ name: 'scan.tif', kind: 'tiff', capturedAt: null }),
      createFile({ name: 'scan.jpg', capturedAt: null }),
      createFile({ name: 'scan.png', kind: 'other', capturedAt: null }),
    ]);
    const importId = crypto.randomUUID();
    await device.add([scan.file], importId);
    const [second] = await device.add([preview.file], importId);
    expect(second?.photoId).toBe(scan.file.photoId);
    const [third] = await device.add([other.file]);
    expect(third?.photoId).toBe(other.file.photoId);
  });
});

describe('files that only look alike stay apart', () => {
  const amountOf = async (names: string[], capturedAt: number | null) => {
    const files = await Promise.all(names.map((name) => createFile({ name, capturedAt })));
    await device.add(files.map(({ file }) => file));
    return (await device.list()).length;
  };
  test('numbered scans', async () => {
    expect(await amountOf(['scan.0001.tif', 'scan.0002.tif'], null)).toBe(2);
  });
  test('names with a time', async () => {
    const at = (time: string) => `WhatsApp Image 2024-01-01 at ${time}.jpeg`;
    expect(await amountOf([at('10.30.05'), at('10.45.10')], null)).toBe(2);
  });
  test('two photos in one second', async () => {
    const names = ['2024-12-24 18.30.05.jpg', '2024-12-24 18.30.05-1.jpg'];
    expect(await amountOf(names, EVENING)).toBe(2);
  });
});

describe('a known file without a capture time', () => {
  const scan = () => createFile({ name: 'old.tif', kind: 'tiff', capturedAt: null });
  const partner = () => createFile({ name: 'old.jpg', capturedAt: null });
  // The device makes up a new id, because it does not know the photo.
  const again = (file: NewFile) => ({ ...file, photoId: crypto.randomUUID() });

  test('gets a partner in a later import', async () => {
    const [{ file: old }, { file: jpeg }] = await Promise.all([scan(), partner()]);
    await device.add([old]);
    const answers = await device.add([jpeg, again(old)]);
    expect(answers.map(({ photoId }) => photoId)).toEqual([old.photoId, old.photoId]);
    expect(await device.list()).toHaveLength(1);
  });

  test('gets a partner in the next request of a later import', async () => {
    const [{ file: old }, { file: jpeg }] = await Promise.all([scan(), partner()]);
    await device.add([old]);
    const { change } = await device.first();
    const importId = crypto.randomUUID();
    await device.add([again(old)], importId);
    // Nobody has to hear about it.
    expect((await device.changes(change)).photos).toEqual([]);
    expect(await device.add([jpeg], importId)).toMatchObject([{ photoId: old.photoId }]);
    expect(await device.list()).toHaveLength(1);
  });

  test('still belongs to the import it came with', async () => {
    const [{ file: old }, { file: jpeg }] = await Promise.all([scan(), partner()]);
    const importId = crypto.randomUUID();
    await device.add([old], importId);
    await device.add([again(old)]);
    expect(await device.add([jpeg], importId)).toMatchObject([{ photoId: old.photoId }]);
  });
});

test('many requests at the same moment lose nothing', async () => {
  const files = await Promise.all(
    Array.from({ length: 12 }, (_, i) => createFile({ name: `IMG_${i}.JPG` })),
  );
  // The page tries again when the answer is DATABASE_BUSY.
  const add = async (file: NewFile) => {
    for (;;) {
      const response = await device.post('/api/files', {
        importId: crypto.randomUUID(),
        files: [file],
      });
      if (response.ok) return;
      expect(await codeOf(response)).toBe('DATABASE_BUSY');
    }
  };
  await Promise.all(files.map(({ file }) => add(file)));
  expect(await device.list()).toHaveLength(12);
  const { results } = await env.DB.prepare('SELECT change FROM photos ORDER BY change').all();
  expect(results.map(({ change }) => change)).toEqual(files.map((_, i) => i + 1));
  expect((await device.first()).months).toEqual([[202612, 12]]);
});

test('sending a request again adds nothing', async () => {
  const files = (await Promise.all([jpg(), dng()])).map(({ file }) => file);
  const importId = crypto.randomUUID();
  const before = [await device.add(files, importId), await device.first()];
  const after = [await device.add(files, importId), await device.first()];
  expect(after).toEqual(before);
});

test('the same content under another name adds nothing', async () => {
  const { file } = await jpg();
  const copy = { ...file, name: 'copy.jpg', photoId: crypto.randomUUID() };
  await device.add([file]);
  expect(await device.add([copy])).toMatchObject([{ photoId: file.photoId }]);
  // Also twice in one request.
  const { file: other } = await jpg({ name: 'other.jpg' });
  const answers = await device.add([
    other,
    { ...other, name: 'b.jpg', photoId: crypto.randomUUID() },
  ]);
  expect(answers.map(({ photoId }) => photoId)).toEqual([other.photoId, other.photoId]);
  expect(await device.list()).toHaveLength(2);
  expect((await device.photo(file.photoId)).files).toHaveLength(1);
});

test('names, times and camera data come back as they were', async () => {
  const { file } = await createFile({
    name: 'DCIM/煙火 "1".JPG',
    capturedAt: EVENING + 120,
    utcOffset: 540,
    ratio: 1.5,
    details: { model: 'Camera X', exposureTime: 0.004, iso: 200 },
  });
  await device.add([file]);
  expect(await device.photo(file.photoId)).toEqual({
    id: file.photoId,
    takenAt: EVENING + 120,
    takenByCamera: true,
    utcOffset: 540,
    ratio: 1.5,
    thumbnail: null,
    preview: null,
    files: [
      {
        hash: file.hash,
        name: '煙火 "1".JPG',
        size: 1000,
        modifiedAt: file.modifiedAt,
        kind: 'jpeg',
        displayable: true,
        capturedAt: EVENING + 120,
        utcOffset: 540,
        details: { model: 'Camera X', exposureTime: 0.004, iso: 200 },
        stored: false,
      },
    ],
  });
});

test('without a capture time, the local time of the last change dates the photo', async () => {
  const { file } = await createFile({
    name: 'scan.tif',
    capturedAt: null,
    // One hour before the new year in UTC, but already January in Taipei.
    modifiedAt: Date.UTC(2025, 11, 31, 23),
    modifiedOffset: 480,
  });
  const importId = crypto.randomUUID();
  await device.add([file], importId);
  expect(await device.photo(file.photoId)).toMatchObject({
    takenAt: Date.UTC(2026, 0, 1, 7),
    takenByCamera: false,
  });
  expect((await device.first()).months).toEqual([[202601, 1]]);

  // A second file knows better, and the photo moves to another month.
  const { file: raw } = await createFile({ name: 'scan.dng', kind: 'raw' });
  await device.add([raw], importId);
  expect(await device.photo(file.photoId)).toMatchObject({ takenAt: EVENING, takenByCamera: true });
  expect((await device.first()).months).toEqual([[202612, 1]]);
});

test('a file that cannot be drawn is listed with its name', async () => {
  const { file } = await createFile({ name: 'IMG_1.HEIC', kind: 'other', displayable: false });
  await device.add([file]);
  expect(await device.list()).toEqual([[file.photoId, EVENING, null, null, null, 3, 'IMG_1.HEIC']]);
});

test('checks many files at once, by name and by hash', async () => {
  const [mine, waiting] = await Promise.all([jpg(), createFile({ name: 'IMG_2.JPG' })]);
  await device.add([mine.file, waiting.file]);
  await device.upload(mine.file.hash, mine.content);
  const { name, size, capturedAt } = mine.file;
  const known = { name, size, capturedAt };
  const files = [
    known,
    { ...known, name: 'IMG_9.JPG' },
    { ...known, size: 1001 },
    { ...known, capturedAt: EVENING + 1000 },
    { ...known, capturedAt: null },
    { name: 'IMG_2.JPG', size: 1000, capturedAt: EVENING },
    { hash: mine.file.hash },
    { hash: waiting.file.hash },
    { hash: 'f'.repeat(64) },
  ];
  const expected = ['stored', 'new', 'new', 'new', 'new', 'waiting', 'stored', 'waiting', 'new'];
  expect(await read(await device.post('/api/files/check', { files }))).toEqual({ files: expected });

  const many = Array.from({ length: 999 }, (_, i) => ({ ...known, name: `IMG_${i}.JPG`, size: 5 }));
  const answer = await read<CheckedFiles>(
    await device.post('/api/files/check', { files: [...many, known] }),
  );
  expect(answer.files.filter((state) => state === 'new')).toHaveLength(999);
  expect(answer.files[999]).toBe('stored');
});

test('incomplete requests are refused as a whole', async () => {
  const { file } = await jpg();
  const post = (body: unknown) => device.post('/api/files', body);
  const importId = crypto.randomUUID();
  for (const wrong of [
    null,
    { files: [file] },
    { importId, files: [{ ...file, hash: file.hash.toUpperCase() }] },
    { importId, files: [{ ...file, photoId: 'photo' }] },
    { importId, files: [{ ...file, name: '' }] },
    { importId, files: [{ ...file, size: -1 }] },
    { importId, files: [{ ...file, capturedAt: '2026' }] },
    { importId, files: [file, { ...file, kind: 'video' }] },
    { importId, files: Array.from({ length: 101 }, () => file) },
    // Two photos cannot have one id.
    { importId, files: [file, (await createFile({ name: 'b.jpg', photoId: file.photoId })).file] },
  ]) {
    const response = await post(wrong);
    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('REQUEST_INVALID');
  }
  expect(await device.list()).toEqual([]);
});
