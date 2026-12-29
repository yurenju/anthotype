import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type ChosenFile,
  filesToImport,
  groupFiles,
  isChosen,
  NOTHING_PRESSED,
  press,
  type Pressed,
  ratioOf,
  sortFiles,
} from './chosen.ts';

const EVENING = Date.UTC(2026, 11, 24, 18);

function choose(...paths: string[]): ChosenFile[] {
  const files = paths.map((path) => {
    const file = new File([''], path.split('/').at(-1) ?? '', { lastModified: EVENING });
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  });
  return sortFiles(files).files;
}
function takenAt(files: ChosenFile[], ...times: (number | null)[]): ChosenFile[] {
  for (const [index, file] of files.entries()) {
    const capturedAt = times[index] ?? null;
    file.metadata = { capturedAt, utcOffset: null, orientation: 1, details: {}, thumbnail: null };
  }
  return files;
}
const names = (files: ChosenFile[]) =>
  groupFiles(files).map(({ files }) => files.map(({ name }) => name).join(' + '));

test('counts what is not a photo', () => {
  const file = (name: string) => new File([''], name);
  const { files, videos, others } = sortFiles(
    ['a.jpg', 'a.mp4', 'b.MOV', 'a.xmp', 'b.xmp', 'notes.txt', '._a.jpg'].map(file),
  );
  assert.deepEqual(
    files.map(({ name }) => name),
    ['a.jpg'],
  );
  assert.equal(videos, 2);
  assert.deepEqual(
    [...others],
    [
      ['xmp', 2],
      ['txt', 1],
    ],
  );
});

test('a JPEG and a RAW of one shot are one photo, wherever they are', () => {
  const files = choose(
    'card/A/PXL_1.RAW-02.ORIGINAL.dng',
    'card/A/PXL_2.jpg',
    'card/B/PXL_1.RAW-01.COVER.jpg',
  );
  takenAt(files, EVENING + 400, EVENING + 1000, EVENING);
  // The newest first, and the JPEG first, because it is faster to draw.
  assert.deepEqual(names(files), [
    'PXL_2.jpg',
    'PXL_1.RAW-01.COVER.jpg + PXL_1.RAW-02.ORIGINAL.dng',
  ]);
});

test('without capture times, only files of one folder belong together', () => {
  const files = choose('A/P1.JPG', 'A/P1.ORF', 'B/P1.JPG', 'B/P1.ORF');
  assert.deepEqual(names(takenAt(files, null, null, null, null)), [
    'P1.JPG + P1.ORF',
    'P1.JPG + P1.ORF',
  ]);
  // The numbers of a camera repeat.
  assert.equal(groupFiles(takenAt(files, 0, 0, EVENING, EVENING)).length, 2);
});

test('a photo is new while one of its files is', () => {
  const files = takenAt(choose('P1.JPG', 'P1.ORF'), EVENING, EVENING);
  const [photo] = groupFiles(files);
  assert.ok(photo);
  assert.equal(filesToImport(photo).length, 2);
  (files[0] as ChosenFile).known = true;
  assert.deepEqual(
    filesToImport(photo).map(({ name }) => name),
    ['P1.ORF'],
  );
});

test('a file without a capture time brings the others of its photo along', () => {
  const files = takenAt(choose('P1.JPG', 'P1.ORF'), EVENING, null);
  const [photo] = groupFiles(files);
  assert.ok(photo);
  (files[0] as ChosenFile).known = true;
  assert.deepEqual(
    filesToImport(photo).map(({ name }) => name),
    ['P1.JPG', 'P1.ORF'],
  );
  (files[1] as ChosenFile).known = true;
  assert.deepEqual(filesToImport(photo), []);
});

test('a shape that the library refuses is no shape', () => {
  assert.equal(ratioOf(3, 2), 1.5);
  assert.equal(ratioOf(3000, 1), null);
  assert.equal(ratioOf(1, 3000), null);
  assert.equal(ratioOf(0, 0), null);
  assert.equal(ratioOf(undefined, undefined), null);
});

test('thousands of files are grouped at once', () => {
  const files = choose(
    ...Array.from({ length: 6000 }, (_, i) => `P${i >> 1}.${i % 2 ? 'ORF' : 'JPG'}`),
  );
  const start = performance.now();
  assert.equal(groupFiles(takenAt(files, ...files.map((_, i) => EVENING + (i >> 1)))).length, 3000);
  const ms = performance.now() - start;
  // Comparing all with all takes seconds.
  assert.ok(ms < 500, `${ms} ms`);
});

test('what someone has pressed stays when more is known about the files', () => {
  // The RAW is read first, and then it is the one that finds the photo.
  const files = choose('a.jpg', 'a.dng', 'b.jpg', 'b.dng');
  const [jpeg, raw, , other] = files;
  assert.ok(jpeg && raw && other);
  const photoOf = (file: ChosenFile) =>
    groupFiles(files).find((photo) => photo.files.includes(file)) ?? assert.fail();
  const isIn = (file: ChosenFile, pressed: Pressed) => isChosen(photoOf(file), pressed);
  const left = press(NOTHING_PRESSED, photoOf(jpeg));
  const { key } = photoOf(jpeg);
  takenAt([raw], EVENING);
  assert.equal(photoOf(jpeg).key, key);
  assert.deepEqual([isIn(jpeg, left), isIn(raw, left), isIn(other, left)], [false, false, true]);
  // They turn out to be two photos.
  takenAt([jpeg], EVENING + 60_000);
  assert.notEqual(photoOf(jpeg), photoOf(raw));
  assert.deepEqual([isIn(jpeg, left), isIn(raw, left)], [false, false]);
  assert.equal(isIn(raw, press(left, photoOf(raw))), true);
  // Files of the next choice have nothing to do with it.
  const [next] = groupFiles(choose('a.jpg', 'a.dng'));
  assert.ok(next);
  assert.equal(isChosen(next, left), true);
});

test('a photo left out stays out when it turns out to be in the trash', () => {
  const [photo] = groupFiles(choose('a.jpg'));
  assert.ok(photo?.files[0]);
  assert.equal(isChosen(photo, NOTHING_PRESSED), true);
  const left = press(NOTHING_PRESSED, photo);
  assert.equal(isChosen(photo, left), false);

  photo.files[0].inTrash = true;
  assert.equal(isChosen(photo, NOTHING_PRESSED), false);
  assert.equal(isChosen(photo, left), false);
  const wanted = press(left, photo);
  assert.equal(isChosen(photo, wanted), true);
  assert.equal(isChosen(photo, press(wanted, photo)), false);
});
