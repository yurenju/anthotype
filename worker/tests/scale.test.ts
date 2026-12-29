import { env } from 'cloudflare:workers';
import { expect, test, vi } from 'vitest';
import type {
  CheckedFiles,
  ErasedPhotos,
  FirstBatch,
  NewFile,
  PhotoBatch,
} from '../../shared/library.ts';
import { MAX_PHOTOS_PER_UPDATE, PART_SIZE } from '../../shared/library.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { createLoggedIn } from './client.ts';
import { fillLibrary } from './fill.ts';
import { createMeter, type Usage } from './meter.ts';
import { createContent, createDevice, createFile, EVENING, read, sha256 } from './photos.ts';

const PHOTOS = 22_000;
// Filling the library takes seconds when the Rust tests run beside it.
vi.setConfig({ testTimeout: 60_000 });

async function gzipSize(text: string): Promise<number> {
  const stream = new Response(text).body as ReadableStream;
  const zipped = stream.pipeThrough(new CompressionStream('gzip'));
  return (await new Response(zipped).arrayBuffer()).byteLength;
}
const kb = (bytes: number) => `${Math.round(bytes / 1000)} KB`;

test('a library of 22,000 photos stays small to send and cheap to read', async () => {
  const meter = createMeter();
  const device = createDevice(await createLoggedIn({ DB: meter.DB }));
  const library = createFakeLibrary({ photos: PHOTOS });
  await fillLibrary(library);
  const report: string[] = [];
  const get = async (name: string, path: string) => {
    const start = performance.now();
    const [text, usage] = await meter.measure(async () => (await device.request(path)).text());
    const time = Math.round(performance.now() - start);
    const zipped = await gzipSize(text);
    report.push(
      `${name}: ${kb(text.length)}, gzip ${kb(zipped)}, ${usage.read} rows read, ${usage.queries} queries, ${time} ms`,
    );
    return { text, zipped, ...usage };
  };

  const first = await get('first batch', '/api/photos');
  const { library: id, photos, months, next, change } = JSON.parse(first.text) as FirstBatch;
  expect(photos).toHaveLength(500);
  expect(months.reduce((sum, [, amount]) => sum + amount, 0)).toBe(PHOTOS);
  expect(first.zipped).toBeLessThan(30_000);
  expect(first.read).toBeLessThan(2000);

  const total = { batches: 1, photos: photos.length, raw: first.text.length, zipped: first.zipped };
  let rowsRead = first.read;
  for (let before = next; before;) {
    const batch = await get(`batch ${total.batches + 1}`, `/api/photos?before=${before}`);
    const rows = JSON.parse(batch.text) as PhotoBatch;
    total.batches += 1;
    total.photos += rows.photos.length;
    total.raw += batch.text.length;
    total.zipped += batch.zipped;
    rowsRead += batch.read;
    before = rows.next;
  }
  report.push(
    `everything: ${total.batches} requests, ${kb(total.raw)}, gzip ${kb(total.zipped)}, ${rowsRead} rows read`,
  );
  expect(total.photos).toBe(PHOTOS);
  expect(total.zipped).toBeLessThan(900_000);
  expect(rowsRead).toBeLessThan(5 * PHOTOS);

  const nothing = await get('no changes', `/api/photos/changes?after=${change}&library=${id}`);
  expect(nothing.read).toBeLessThan(10);
  const some = await get('100 changes', `/api/photos/changes?after=${change - 100}&library=${id}`);
  expect(some.read).toBeLessThan(500);

  const known = library.files.slice(0, 1000);
  const [, check] = await meter.measure(() =>
    device.post('/api/files/check', {
      files: known.map(({ name, size, capturedAt }) => ({ name, size, capturedAt })),
    }),
  );
  report.push(`check 1000 files by name: ${check.read} rows read`);
  expect(check.read).toBeLessThan(10_000);

  console.log(`22,000 photos\n${report.join('\n')}`);
});

test('the list stays cheap to read when every file of every photo was edited', async () => {
  const meter = createMeter();
  const device = createDevice(await createLoggedIn({ DB: meter.DB }));
  const library = createFakeLibrary({ photos: PHOTOS });
  await fillLibrary(library);
  // And a second file for each photo, so that there is something to choose from.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO files (hash, photo_id, name, size, modified_at, kind, displayable, details)
       SELECT 'other ' || id, id, 'other', 1, 0, 'raw', 0, '{}' FROM photos`,
    ),
    env.DB.prepare(
      `INSERT INTO edits (file, photo_id, revision, write, steps, current, edited_at, pictured,
         edited_thumbnail, edited_preview, edited_ratio, edited_color)
       SELECT hash, photo_id, 1, 'w', 2, 1, 1, 's', '11112222', '33334444', 1500, 255 FROM files`,
    ),
  ]);
  const files = await env.DB.prepare('SELECT count(*) AS n FROM files').first<{ n: number }>();
  const perPhoto = (files?.n ?? 0) / PHOTOS;
  const report: string[] = [`${perPhoto.toFixed(2)} files for each photo`];
  const get = async (path: string) => {
    const start = performance.now();
    const [text, usage] = await meter.measure(async () => (await device.request(path)).text());
    const ms = Math.round(performance.now() - start);
    report.push(`${path.slice(0, 20)}: ${usage.read} rows read, ${ms} ms`);
    return { ...usage, ...(JSON.parse(text) as FirstBatch) };
  };
  const first = await get('/api/photos');
  expect(first.photos).toHaveLength(500);
  expect(first.photos.every((row) => row[4] === '11112222')).toBe(true);
  const second = await get(`/api/photos?before=${first.next}`);
  expect(second.photos).toHaveLength(2500);
  console.log(`everything edited\n${report.join('\n')}`);
  // Of each photo: its row and its place in the index of the list. Of each file:
  // its edits, their place in the index, and once more to sort them. And then the
  // one that is shown.
  const rows = (photos: number) => photos * (3 + 3 * perPhoto) + 200;
  expect(first.read).toBeLessThan(rows(500));
  expect(second.read).toBeLessThan(rows(2500));
});

test('names that repeat all the time do not make an import expensive', async () => {
  const meter = createMeter();
  const device = createDevice(await createLoggedIn({ DB: meter.DB }));
  // Two thousand photos from many cards, all named alike and even of the same
  // size, as uncompressed RAW files are.
  const { photos, files, months } = createFakeLibrary({ photos: 2000 });
  const alike = photos.map((photo, i) => ({ ...photo, shot: 'IMG_0001', takenAt: i * 60_000 }));
  const theirs = alike.map(({ id, takenAt }, i) => ({
    ...(files[i] as (typeof files)[0]),
    photoId: id,
    name: 'IMG_0001.RAW',
    size: 25_000_000,
    capturedAt: takenAt,
  }));
  await fillLibrary({
    photos: alike.map((photo) => ({ ...photo, takenByCamera: true })),
    files: theirs,
    months,
  });

  const asked = theirs.slice(0, 1000);
  const [answer, check] = await meter.measure(() =>
    device.post('/api/files/check', {
      files: asked.map(({ name, size, capturedAt }) => ({ name, size, capturedAt })),
    }),
  );
  expect((await read<CheckedFiles>(answer)).files).toEqual(asked.map(() => 'stored'));
  expect(check.read).toBeLessThan(10_000);

  const added = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      createFile({ name: 'IMG_0001.JPG', capturedAt: i * 60_000 }),
    ),
  );
  const [answers, add] = await meter.measure(() => device.add(added.map(({ file }) => file)));
  expect(answers.map(({ photoId }) => photoId)).toEqual(
    alike.slice(0, 100).map(({ id: photoId }) => photoId),
  );
  expect(add.read).toBeLessThan(3000);
});

test('importing a photo writes few enough rows for thousands a day', async () => {
  const meter = createMeter();
  const device = createDevice(await createLoggedIn({ DB: meter.DB }));
  await fillLibrary(createFakeLibrary({ photos: PHOTOS }));

  // A hundred files like those of a phone: a JPEG and a DNG for each photo.
  const files: Awaited<ReturnType<typeof createFile>>[] = [];
  for (let i = 0; i < 50; i++) {
    const shared = { capturedAt: EVENING + i * 1000 };
    files.push(await createFile({ name: `PXL_${i}.RAW-01.COVER.jpg`, ...shared }));
    files.push(await createFile({ name: `PXL_${i}.RAW-02.ORIGINAL.dng`, kind: 'raw', ...shared }));
  }
  const report: string[] = [];
  const measure = async (name: string, work: () => Promise<unknown>): Promise<Usage> => {
    const [, usage] = await meter.measure(work);
    report.push(
      `${name}: ${usage.written} rows written, ${usage.read} read, ${usage.queries} queries`,
    );
    expect(usage.queries).toBeLessThan(50);
    return usage;
  };
  const added = await measure('announce 100 files', () =>
    device.add(files.map(({ file }) => file)),
  );
  expect(added.read).toBeLessThan(3000);

  const [jpg] = files as [(typeof files)[0]];
  const small = await measure('store a small original', () =>
    device.upload(jpg.file.hash, jpg.content),
  );

  const raw = createContent(3 * PART_SIZE - 5);
  const { file } = await createFile({ name: 'PXL_99.dng', kind: 'raw' }, raw);
  await device.add([file]);
  const id = crypto.randomUUID();
  const start = await measure('start a large original', () => device.start(id, file.hash));
  const part = await measure('store a part', () => device.sendPart(id, 1, raw));
  for (const number of [2, 3]) await read(await device.sendPart(id, number, raw));
  const complete = await measure('complete a large original', () => device.complete(id));

  const image = createContent(1000);
  const hash = await sha256(image);
  const path = (kind: string) => `/api/photos/${jpg.file.photoId}/${kind}?hash=${hash}`;
  const thumbnail = await measure('store a thumbnail', () =>
    device.send('PUT', `${path('thumbnail')}&ratio=1.5&color=0`, image, 'image/webp'),
  );
  const preview = await measure('store a preview', () =>
    device.send('PUT', path('preview'), image, 'image/webp'),
  );

  const images = thumbnail.written + preview.written;
  const single = added.written / 50 + small.written + images;
  const large = start.written + 3 * part.written + complete.written;
  const pair = single + large;
  report.push(`a JPEG and a DNG of 24 MB: ${pair} rows written, ${Math.floor(1e5 / pair)} a day`);
  console.log(`rows of an import\n${report.join('\n')}`);
  expect(pair).toBeLessThan(50);
});

test('marking 1,000 photos is one request, and cheap enough for a day', async () => {
  const meter = createMeter();
  const device = createDevice(await createLoggedIn({ DB: meter.DB }));
  const library = createFakeLibrary({ photos: PHOTOS });
  await fillLibrary(library);
  const some = library.photos.slice(5000, 5000 + MAX_PHOTOS_PER_UPDATE).map(({ id }) => id);
  const send = (fields: object) =>
    device.request('/api/photos', {
      method: 'PATCH',
      body: JSON.stringify({ photos: some.map((id) => ({ id, ...fields })) }),
    });
  const report: string[] = [];
  const measure = async (name: string, fields: object) => {
    const start = performance.now();
    const [response, usage] = await meter.measure(() => send(fields));
    await read(response);
    const ms = Math.round(performance.now() - start);
    report.push(
      `${name}: ${usage.written} rows written, ${usage.read} read, ${usage.queries} queries, ${ms} ms`,
    );
    return usage;
  };
  const both = await measure('flag and stars of 1,000 photos', { flag: 1, stars: 3 });
  const again = await measure('the same again', { flag: 1, stars: 3 });
  const deleted = await measure('into the trash', { trashed: true });
  const deletedAgain = await measure('into the trash again', { trashed: true });
  const marked = await measure('one of these again, in the trash', { stars: 1 });
  const returned = await measure('out of the trash', { trashed: false });
  console.log(`marks\n${report.join('\n')}`);
  // The photo, its place in the index of the change numbers, and the last number once.
  // That leaves room for more than 40,000 photos in a day.
  expect(both.written).toBeLessThanOrEqual(2 * MAX_PHOTOS_PER_UPDATE + 1);
  expect(both.queries).toBeLessThan(10);
  // Not the whole library, however large it is.
  expect(both.read).toBeLessThan(PHOTOS);
  expect(again.written).toBe(0);
  // Its place in the index of the trash as well, and the months of all of them.
  for (const moved of [deleted, returned]) {
    expect(moved.written).toBeLessThanOrEqual(3 * MAX_PHOTOS_PER_UPDATE + 50);
    expect(moved.read).toBeLessThan(PHOTOS);
  }
  expect(deletedAgain.written).toBe(0);
  expect(marked.written).toBeLessThanOrEqual(3 * MAX_PHOTOS_PER_UPDATE + 1);
});

test('a trash with thousands of photos is cheap to read and to empty', async () => {
  const meter = createMeter();
  const device = createDevice(await createLoggedIn({ DB: meter.DB }));
  const library = createFakeLibrary({ photos: PHOTOS });
  await fillLibrary(library);
  const thrown = library.photos.slice(0, 5000).map(({ id }) => id);
  for (let i = 0; i < thrown.length; i += MAX_PHOTOS_PER_UPDATE) {
    const photos = thrown.slice(i, i + MAX_PHOTOS_PER_UPDATE).map((id) => ({ id, trashed: true }));
    await read(
      await device.request('/api/photos', { method: 'PATCH', body: JSON.stringify({ photos }) }),
    );
  }
  const report: string[] = [];
  const measure = async (name: string, work: () => Promise<Response>) => {
    const start = performance.now();
    const [text, usage] = await meter.measure(async () => (await work()).text());
    const ms = Math.round(performance.now() - start);
    report.push(
      `${name}: ${kb(text.length)}, gzip ${kb(await gzipSize(text))}, ${usage.written} rows written, ${usage.read} read, ${usage.queries} queries, ${ms} ms`,
    );
    return { text, ...usage };
  };
  const batch = await measure('2,500 photos in the trash', () => device.request('/api/trash'));
  expect(batch.read).toBeLessThan(20_000);
  const first = await measure('the list, without them', () => device.request('/api/photos'));
  expect(first.read).toBeLessThan(12_000);
  const begin = await measure('begin to erase 1,000', () =>
    device.post('/api/trash/erase', { photos: thrown.slice(0, MAX_PHOTOS_PER_UPDATE) }),
  );
  expect(begin.queries).toBeLessThan(10);
  const some = await measure('erase the first of them', () =>
    device.post('/api/trash/erase/continue'),
  );
  const { erased, left } = JSON.parse(some.text) as ErasedPhotos;
  expect(erased + left).toBe(MAX_PHOTOS_PER_UPDATE);
  report.push(`${erased} photos at once, ${some.written / erased} rows written for each`);
  console.log(`the trash\n${report.join('\n')}`);
  expect(some.queries).toBeLessThan(50);
  expect(some.read).toBeLessThan(5000);
});

test('an import that others keep getting in the way of stays within one request', async () => {
  const meter = createMeter();
  let reads = 0;
  let onRead: (read: number) => Promise<unknown> = async () => {};
  const DB = {
    prepare: (sql: string) => meter.DB.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const results = await meter.DB.batch(statements);
      // Only the one that reads has the number and an answer about strays.
      if (statements.length === 5) await onRead(++reads);
      return results;
    },
  } as unknown as D1Database;
  const device = createDevice(await createLoggedIn({ DB }));
  const change = () => env.DB.prepare('UPDATE library SET last_change = last_change + 1').run();
  const { file: erased } = await createFile({ name: 'A.JPG' });
  await device.add([erased]);
  const announce = (file: NewFile) =>
    device.post('/api/files', { importId: crypto.randomUUID(), files: [file] });
  reads = 0;
  onRead = change;
  const { file } = await createFile({ name: 'B.JPG' });
  const [busy, all] = await meter.measure(() => announce(file));
  expect(busy.status).toBe(503);
  const queries = [all.queries];
  // And with something to erase, which any of the attempts may find.
  for (let when = reads - 1; when > 0; when--) {
    reads = 0;
    onRead = async (read) => {
      await change();
      if (read === when) {
        await env.DB.prepare('UPDATE photos SET trashed_at = 1, erase_at = 1').run();
      }
    };
    const { file } = await createFile({ name: 'A.JPG', hash: erased.hash });
    const [refused, usage] = await meter.measure(() => announce(file));
    expect(refused.status).toBe(503);
    queries.push(usage.queries);
    onRead = async () => {};
    await device.post('/api/trash/erase/continue');
    await device.add([{ ...file, photoId: crypto.randomUUID() }]);
  }
  console.log(`an import that others are in the way of: ${queries.join(', ')} queries`);
  // Once in a while, the login needs one more to go on for longer.
  expect(Math.max(...queries)).toBeLessThan(50);
});
