import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileEdits } from '../../../shared/edits.ts';
import { type FileKind, type Photo, previewPath } from '../../../shared/library.ts';
import { lookOf } from '../device/testing/device.ts';
import { Device } from '../import/testing/device.ts';
import {
  comingFile,
  type FilesSeen,
  pictureOfFile,
  shownFileOf,
  usualFile,
} from './file-pictures.ts';
import type { ShownFile } from './files.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const KINDS: Record<string, FileKind> = { dng: 'raw', jpg: 'jpeg', heic: 'other' };
const files = (...names: string[]) =>
  names.map((name): ShownFile => {
    const kind = KINDS[name.split('.')[1] ?? ''] ?? 'other';
    return { name, hash: name, kind, size: 1, details: {}, state: 'stored', copy: null };
  });
const [JPG, RAW] = ['a.jpg', 'a.dng'] as const;
type Known = Partial<Photo['files'][number]>;
const photo = (change: Partial<Photo> = {}, jpg: Known = {}, raw: Known = {}) =>
  ({
    ...{ id: ID, thumbnail: 'aaaaaaaa', originalThumbnail: 'aaaaaaaa', edits: null },
    ...{ preview: 'bbbbbbbb', originalPreview: 'bbbbbbbb', ...change },
    files: [
      {
        hash: RAW,
        kind: 'raw',
        stored: true,
        displayable: true,
        edits: null,
        preview: null,
        ...raw,
      },
      {
        hash: JPG,
        kind: 'jpeg',
        stored: true,
        displayable: true,
        edits: null,
        preview: null,
        ...jpg,
      },
    ],
  }) as Photo;
const seen = (change: Partial<FilesSeen> = {}): FilesSeen => ({
  ...{ files: files(JPG, RAW), photo: photo(), own: new Map() },
  ...{ imported: new Map(), made: new Map(), coming: null, source: null },
  ...change,
});
const edits = (editedAt: number, name = 'eeeeeeee'): FileEdits => ({
  ...{ revision: 1, current: 1, editedAt },
  look: { thumbnail: name, preview: 'ffffffff', ratio: 0.8, color: 0 },
});
const own = (editedAt: number, isOriginal: boolean) => ({
  ...{ ...lookOf(1), step: 's', madeAt: 0, editedAt, isOriginal },
});

test('without edits, the library shows the file that the import has used', () => {
  assert.equal(usualFile(seen()), JPG);
  // The RAW was there first, and the HEIC of it came later.
  const both = files('a.heic', RAW);
  const claimed = photo({}, {}, { preview: 'bbbbbbbb' });
  assert.equal(usualFile(seen({ files: both, photo: claimed })), RAW);
  // Nobody could draw the JPG.
  assert.equal(usualFile(seen({ photo: photo({}, { displayable: false }) })), RAW);
  // Before the cloud knows the photo, the import does.
  assert.equal(usualFile(seen({ photo: null, coming: RAW })), RAW);
  assert.equal(usualFile(seen({ photo: null })), JPG);
  assert.equal(usualFile(seen({ photo: null, files: [] })), null);
});

test('with edits, it shows the file that was edited last', () => {
  const both = photo({}, { edits: edits(100) }, { edits: edits(200) });
  assert.equal(shownFileOf(seen({ photo: both })), RAW);
  const later = new Map([[JPG, own(300, false)]]);
  assert.equal(shownFileOf(seen({ photo: both, own: later })), JPG);
  const reset = new Map([[RAW, own(300, true)]]);
  assert.equal(shownFileOf(seen({ photo: both, own: reset })), JPG);
  assert.equal(shownFileOf(seen()), JPG);
  // An older answer only says it about one file.
  const older = { file: RAW, revision: 1, current: 1, isShown: true };
  const undefinedEdits = { edits: undefined } as unknown as Known;
  assert.equal(
    shownFileOf(seen({ photo: photo({ edits: older }, undefinedEdits, undefinedEdits) })),
    RAW,
  );
});

test('what an import has turned only counts while nobody has done anything', () => {
  const turned = Date.UTC(2000, 0, 1);
  const used = Date.UTC(2026, 11, 24);
  const shown = (jpg: FileEdits | null, raw: FileEdits | null, mine?: ReturnType<typeof own>) =>
    shownFileOf(
      seen({
        photo: photo({}, { edits: jpg }, { edits: raw }),
        own: new Map(mine ? [[JPG, mine]] : []),
      }),
    );
  const reset: FileEdits = { ...edits(used), current: 0, look: null };
  assert.equal(shown(null, edits(turned)), RAW);
  assert.equal(shown(edits(turned + 1000), edits(turned)), JPG);
  assert.equal(shown(reset, edits(turned)), JPG);
  assert.equal(shown(edits(turned + 1000), edits(turned), own(used, true)), JPG);
  assert.equal(shown(edits(turned + 1000), edits(used)), RAW);
  // Someone has edited both, and reset one.
  assert.equal(shown(reset, edits(used - 1)), RAW);
});

test('a file with edits is shown with them, from here or from the cloud', () => {
  const both = photo({}, {}, { edits: edits(200) });
  assert.deepEqual(pictureOfFile(seen({ photo: both }), RAW), {
    ...{ key: 'eeeeeeee', image: previewPath(ID, 'ffffffff'), isPlain: false },
    ratio: 0.8,
  });
  const mine = own(300, false);
  const picture = pictureOfFile(seen({ photo: both, own: new Map([[RAW, mine]]) }), RAW);
  assert.equal(picture?.image, mine.preview.blob);
  assert.equal(picture?.key, mine.thumbnail.hash.slice(0, 8));
});

test('without edits, any picture of exactly this file will do', () => {
  const plain = (change: Partial<FilesSeen>, hash: string = RAW) => {
    const picture = pictureOfFile(seen(change), hash);
    assert.ok(!picture || (picture.isPlain && picture.key === 'plain'));
    return picture?.image ?? null;
  };
  // That of the import shows the JPG, and nobody has made one of the RAW.
  assert.equal(plain({}, JPG), previewPath(ID, 'bbbbbbbb'));
  assert.equal(plain({}), null);
  // Another device has.
  assert.equal(
    plain({ photo: photo({}, {}, { preview: 'cccccccc' }) }),
    previewPath(ID, 'cccccccc'),
  );
  const [made, imported] = [new Blob(['made']), new Blob(['imported'])];
  assert.equal(plain({ made: new Map([[RAW, made]]) }), made);
  assert.equal(plain({ photo: null, imported: new Map([[RAW, imported]]) }), imported);
  const reset = own(300, true);
  assert.equal(plain({ own: new Map([[RAW, reset]]) }), reset.preview.blob);
  // While the library shows edits, an older answer does not say how it was before.
  const isShown = { file: RAW, revision: 1, current: 1, isShown: true };
  const older = photo({ edits: isShown, originalPreview: undefined } as Partial<Photo>);
  assert.equal(plain({ photo: older }, JPG), null);
  const { originalPreview: _, ...old } = photo();
  assert.equal(plain({ photo: old }, JPG), previewPath(ID, 'bbbbbbbb'));
});

test('nobody guesses whose preview it is when the first import decides that', () => {
  // This one came from a version that did not say it.
  const old = photo();
  const [raw, jpg] = old.files as [Photo['files'][number], Photo['files'][number]];
  const heic = { ...jpg, hash: 'a.heic', kind: 'other' } as const;
  const both = seen({ files: files('a.heic', RAW), photo: { ...old, files: [raw, heic] } });
  assert.equal(shownFileOf(both), null);
  assert.deepEqual([pictureOfFile(both, RAW), pictureOfFile(both, 'a.heic')], [null, null]);
  // Its preview comes after the original.
  const waiting = { ...old, files: [raw, { ...heic, stored: false }] };
  assert.equal(usualFile(seen({ files: files('a.heic', RAW), photo: waiting })), RAW);
  // A JPEG always takes the place of the others, but there may be two.
  assert.equal(usualFile(seen({ photo: { ...old, files: [raw, heic, jpg] } })), JPG);
  const second = { ...jpg, hash: 'b.jpg' };
  assert.equal(usualFile(seen({ photo: { ...old, files: [raw, jpg, second] } })), null);
});

test('a file on its way only decides how the photo looks when the cloud takes its picture', () => {
  const device = new Device();
  const add = (name: string, change = {}) => {
    const file = device.add(name, name, change);
    device.images.set(file.id, { thumbnail: new Blob(), preview: new Blob() });
    return file;
  };
  const isComing = (file: ReturnType<typeof add>, known: Photo | null) =>
    comingFile(device, [file], known) === file.hash;
  const raw = add('a.dng', { joins: ID });
  const jpg = add('a.jpg', { joins: ID });
  // The photo has a picture already.
  assert.deepEqual([isComing(raw, photo()), isComing(jpg, photo())], [false, true]);
  assert.deepEqual([isComing(raw, null), isComing(jpg, null)], [false, true]);
  // Nobody has made one so far.
  assert.equal(isComing(raw, photo({ preview: null })), true);
  assert.equal(isComing(add('b.dng'), null), true);
  // The cloud has accepted it, and says whether it wants the picture.
  const imagesToSend = ['preview'];
  assert.equal(isComing(add('c.dng', { photoId: ID, imagesToSend }), photo()), true);
  assert.equal(isComing(add('d.dng', { photoId: ID }), photo()), false);
  assert.equal(comingFile(device, [raw, jpg], null), jpg.hash);
  assert.equal(comingFile(device, [device.add('e.jpg', 'e')], null), null);
});
