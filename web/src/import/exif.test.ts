import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  exifBlock,
  type HeicTurn,
  jpegWithExif,
  makeHeic,
  makeTiff,
  tiffWithExif,
} from '../../../shared/testing/photo-files.ts';
import { readMetadata, readOrientation, refusalOfDng } from './exif.ts';

/** 40 x 30 pixels, as far as its header says. There is no picture inside. */
const JPEG = new Uint8Array([
  ...[0xff, 0xd8],
  ...[0xff, 0xdb, 0, 4, 1, 1],
  ...[0xff, 0xc0, 0, 11, 8, 0, 30, 0, 40, 1, 1, 0x11, 0],
  ...[0xff, 0xda, 0, 2, 0, 0, 0xff, 0xd9],
]);
const sample = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../samples/${name}`, import.meta.url)));

const EVENING = {
  capturedAt: '2026:12:24 18:30:05',
  fraction: '743000',
  offset: '+09:00',
  orientation: 6,
  make: 'Anthotype',
  model: 'Test 1',
  aperture: 1.7,
  iso: 200,
};
/** What the clock on the wall showed, wherever this test runs. */
const TIME = Date.UTC(2026, 11, 24, 18, 30, 5, 743);

test('reads the clock of the camera, whatever the time zone of this device', async () => {
  for (const [name, file] of Object.entries({
    jpeg: jpegWithExif(JPEG, EVENING),
    dng: tiffWithExif(sample('neutral.dng'), EVENING),
    tiff: makeTiff(60, 40, EVENING),
    heic: makeHeic(EVENING),
  })) {
    const { capturedAt, utcOffset, orientation, details } = await readMetadata(new Blob([file]));
    assert.equal(capturedAt, TIME, name);
    assert.equal(utcOffset, 540, name);
    assert.equal(orientation, 6, name);
    const { make, model, aperture, iso } = details;
    assert.deepEqual(
      { make, model, aperture, iso },
      { make: 'Anthotype', model: 'Test 1', aperture: 1.7, iso: 200 },
      name,
    );
  }
});

test('says how large the photo is when it stands upright', async () => {
  const size = async (file: Uint8Array<ArrayBuffer>) => {
    const { width, height } = (await readMetadata(new Blob([file]))).details;
    return [width, height];
  };
  assert.deepEqual(await size(JPEG), [40, 30]);
  assert.deepEqual(await size(jpegWithExif(JPEG, { orientation: 8 })), [30, 40]);
  assert.deepEqual(await size(makeTiff(60, 40, { orientation: 3 })), [60, 40]);
});

test('says how a file stands, by the numbers that decide when it is drawn', async () => {
  const read = (file: Uint8Array<ArrayBuffer>) => readOrientation(new Blob([file]));
  assert.equal(await read(JPEG), 1);
  for (const orientation of [3, 6, 8]) {
    assert.equal(await read(jpegWithExif(JPEG, { orientation })), orientation);
    assert.equal(await read(tiffWithExif(sample('neutral.dng'), { orientation })), orientation);
    assert.equal(await read(makeTiff(60, 40, { orientation })), orientation);
  }
  // The same table as in crates/heic/src/orientation.rs, from what libheif writes.
  // The EXIF data of such a file is only a copy, and nobody uses it.
  const heic: [HeicTurn[], number][] = [
    [[], 1],
    [[{ imir: 1 }], 2],
    [[{ irot: 2 }], 3],
    [[{ imir: 0 }], 4],
    [[{ irot: 3 }, { imir: 1 }], 5],
    [[{ irot: 3 }], 6],
    [[{ irot: 3 }, { imir: 0 }], 7],
    [[{ irot: 1 }], 8],
  ];
  for (const [turns, orientation] of heic) {
    assert.equal(await read(makeHeic({ orientation: 6 }, 3, turns)), orientation);
  }
  assert.equal(await read(new Uint8Array(100)), null);
});

test('a PNG may say how it stands, and what a WebP says is not used', async () => {
  const chunk = (type: string, data: Uint8Array) => {
    const head = new DataView(new ArrayBuffer(4));
    head.setUint32(0, data.length);
    return [...new Uint8Array(head.buffer), ...new TextEncoder().encode(type), ...data, 0, 0, 0, 0];
  };
  const png = (...chunks: number[][]) =>
    new Blob([
      new Uint8Array([
        ...[0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10],
        ...chunk('IHDR', new Uint8Array(13)),
        ...chunks.flat(),
        ...chunk('IDAT', new Uint8Array(9)),
      ]),
    ]);
  assert.equal(await readOrientation(png()), 1);
  assert.equal(await readOrientation(png(chunk('eXIf', exifBlock({ orientation: 8 })))), 8);
  // The browser and our decoder do not agree about it.
  const webp = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8X');
  assert.equal(await readOrientation(new Blob([webp])), null);
});

test('finds the small picture inside', async () => {
  const thumbnail = new Uint8Array(3000).fill(7);
  const file = new Blob([jpegWithExif(JPEG, { thumbnail })]);
  const found = (await readMetadata(file)).thumbnail;
  assert.equal(found?.type, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await found.arrayBuffer()), thumbnail);
});

test('knows the names of other makers for a TIFF', async () => {
  const orf = exifBlock(EVENING);
  orf.set(new TextEncoder().encode('IIRO'));
  assert.equal((await readMetadata(new Blob([orf]))).capturedAt, TIME);
  const raf = new Uint8Array(200);
  raf.set(new TextEncoder().encode('FUJIFILMCCD-RAW'));
  new DataView(raf.buffer).setUint32(84, 200);
  const file = new Blob([raf, jpegWithExif(JPEG, EVENING)]);
  assert.equal((await readMetadata(file)).capturedAt, TIME);
});

/** Counts how often a file is opened, and how much of it is read. */
function watched(file: Blob) {
  const seen = { opened: 0, bytes: 0 };
  const slice = file.slice.bind(file);
  file.slice = (start = 0, end = file.size, type = '') => {
    seen.opened++;
    seen.bytes += Math.min(end, file.size) - start;
    return slice(start, end, type);
  };
  file.stream = () => {
    seen.opened++;
    let at = 0;
    return new ReadableStream(
      {
        async pull(controller) {
          const piece = new Uint8Array(await slice(at, at + 65_536).arrayBuffer());
          at += piece.length;
          seen.bytes += piece.length;
          if (piece.length) controller.enqueue(piece);
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    );
  };
  return { file, seen };
}
/** A TIFF whose directory is only at `at`, after a gap. */
function withDirectoryAt(at: number): Blob {
  const block = exifBlock(EVENING);
  const tiff = new Uint8Array(at + block.length);
  tiff.set(block.subarray(0, 8));
  tiff.set(block, at);
  const view = new DataView(tiff.buffer);
  const little = block[0] === 0x49;
  const first = view.getUint32(4, little);
  view.setUint32(4, at + first, little);
  // Everything that points somewhere moves along.
  const move = (place: number) => {
    const count = view.getUint16(place, little);
    for (let entry = place + 2; entry < place + 2 + count * 12; entry += 12) {
      const tag = view.getUint16(entry, little);
      const size = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8][view.getUint16(entry + 2, little)] ?? 0;
      const value = view.getUint32(entry + 8, little);
      if (tag === 0x8769 || size * view.getUint32(entry + 4, little) > 4) {
        view.setUint32(entry + 8, value + at, little);
      }
      if (tag === 0x8769) move(value + at);
    }
  };
  move(at + first);
  return new Blob([tiff]);
}

test('opens a large file once and only reads its start', async () => {
  const dng = tiffWithExif(sample('neutral.dng'), EVENING);
  const { file, seen } = watched(new Blob([dng, new Uint8Array(30_000_000)]));
  assert.equal((await readMetadata(file)).capturedAt, TIME);
  assert.equal(seen.opened, 1);
  assert.ok(seen.bytes < 300_000, `${seen.bytes} bytes`);
});

test('opens a file once when it has to go on for some megabytes', async () => {
  const { file, seen } = watched(withDirectoryAt(5_000_000));
  assert.equal((await readMetadata(file)).capturedAt, TIME);
  assert.equal(seen.opened, 1);
});

test('takes the small picture along when it is some megabytes away', async () => {
  // Like the DNG of a Pixel: a preview as a JPEG in one strip.
  const [WIDTH, AT, LENGTH] = [40, 5_000_000, 3000];
  const tiff = new Uint8Array(AT + LENGTH + 20_000_000);
  tiff.set([0x49, 0x49, 42, 0, 8, 0, 0, 0, 5, 0]);
  tiff.fill(7, AT, AT + LENGTH);
  const view = new DataView(tiff.buffer);
  for (const [index, [tag, value]] of [
    [0xfe, 1],
    [0x100, WIDTH],
    [0x103, 7],
    [0x111, AT],
    [0x117, LENGTH],
  ].entries()) {
    view.setUint16(10 + index * 12, tag as number, true);
    view.setUint16(12 + index * 12, 4, true);
    view.setUint32(14 + index * 12, 1, true);
    view.setUint32(18 + index * 12, value as number, true);
  }
  const { file, seen } = watched(new Blob([tiff]));
  const { thumbnail } = await readMetadata(file);
  assert.deepEqual(
    new Uint8Array((await thumbnail?.arrayBuffer()) ?? []),
    new Uint8Array(LENGTH).fill(7),
  );
  assert.equal(seen.opened, 1);
});

test('does not read everything before a directory at the end', async () => {
  const { file, seen } = watched(withDirectoryAt(20_000_000));
  assert.equal((await readMetadata(file)).capturedAt, TIME);
  assert.ok(seen.bytes < 300_000, `${seen.bytes} bytes`);
});

test('finds the time of a HEIC with thousands of tiles', async () => {
  // 48 megapixels of an iPhone are a few hundred; other cameras use smaller ones.
  for (const tiles of [400, 5000]) {
    const { capturedAt } = await readMetadata(new Blob([makeHeic(EVENING, tiles)]));
    assert.equal(capturedAt, TIME, `${tiles} tiles`);
  }
});

test('a time that the library cannot keep is no capture time', async () => {
  const time = async (capturedAt: string) =>
    (await readMetadata(new Blob([jpegWithExif(JPEG, { capturedAt })]))).capturedAt;
  assert.equal(await time('9999:12:31 23:59:59'), null);
  assert.equal(await time('9998:12:31 23:59:59'), Date.UTC(9998, 11, 31, 23, 59, 59));
});

test('a camera without a clock, and damaged files, have no capture time', async () => {
  const time = async (file: Uint8Array<ArrayBuffer>) =>
    (await readMetadata(new Blob([file]))).capturedAt;
  assert.equal(await time(jpegWithExif(JPEG, { capturedAt: '0000:00:00 00:00:00' })), null);
  assert.equal(await time(jpegWithExif(JPEG, { capturedAt: '    :  :     :  :  ' })), null);
  assert.equal(await time(JPEG), null);
  assert.equal(await time(new Uint8Array()), null);
  assert.equal(await time(sample('damaged.dng')), null);
  // Cut or changed anywhere, it must end and not throw.
  const whole = jpegWithExif(JPEG, EVENING);
  for (let at = 0; at < whole.length; at++) {
    await time(whole.slice(0, at));
    const changed = whole.slice();
    changed[at] = 0xff;
    await time(changed);
    const heic = makeHeic(EVENING);
    if (at < heic.length) {
      heic[at] = 0xff;
      await time(heic);
    }
  }
});

/** One tag of the first directory has another number. */
function changed(
  content: Uint8Array<ArrayBuffer>,
  tag: number,
  becomes: [tag: number, value: number],
) {
  const view = new DataView(content.buffer);
  const first = view.getUint32(4, true);
  const entries = Array.from({ length: view.getUint16(first, true) }, (_, i) => first + 2 + i * 12);
  const entry = entries.find((at) => view.getUint16(at, true) === tag);
  assert.ok(entry);
  view.setUint16(entry, becomes[0], true);
  view.setUint16(entry + 2, 3, true);
  view.setUint32(entry + 4, 1, true);
  view.setUint32(entry + 8, becomes[1], true);
  return content;
}

test('a DNG that the decoder is going to refuse is known by its start', async () => {
  const refusal = (content: Uint8Array<ArrayBuffer>) => refusalOfDng(new Blob([content]));
  // What the decoder says about these is tested in crates/cli/tests/cli.rs.
  assert.equal(await refusal(sample('x-trans.dng')), 'raw');
  for (const name of ['neutral.dng', 'gain-map.dng', 'look.dng', 'white-xy.dng', 'damaged.dng']) {
    assert.equal(await refusal(sample(name)), null, name);
  }
  // Every color at every place, like files of phones and of other programs.
  const linear = changed(sample('neutral.dng'), 0x106, [0x106, 34892]);
  assert.equal(await refusal(linear), 'raw');
  // Only floating point numbers make it certain. The tag that goes is not needed here.
  assert.equal(await refusal(changed(linear, 0x115, [0x153, 3])), 'merged');
  assert.equal(await refusal(changed(sample('neutral.dng'), 0x115, [0x153, 3])), 'raw');
  assert.equal(await refusal(JPEG), null);
  assert.equal(await refusal(new Uint8Array()), null);
});
