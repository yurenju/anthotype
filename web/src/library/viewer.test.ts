import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { FileEdits } from '../../../shared/edits.ts';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { type Photo, previewPath } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { lookOf } from '../device/testing/device.ts';
import { Store } from '../store.ts';
import { nameOf } from '../sync/look.ts';
import type { EditedPicture } from '../sync/pictures.ts';
import { settle } from '../testing/edit-page.ts';
import { type EditStatus, NOTHING } from './edit-status.ts';
import { fromImport } from './file-pictures.ts';
import type { ShownFile } from './files.ts';
import type { Report } from './originals.ts';
import type { Opened } from './preview-loader.ts';
import { FileViewer } from './viewer.ts';

const [A, B, RENAMED] = ['a', 'b', 'c'];
const [JPG, RAW] = ['jpg', 'raw'];
type Image = { naturalWidth: number; naturalHeight: number; url: string };
interface Asked {
  photo: string;
  hash: string;
  report: Report;
  signal: AbortSignal;
  answer: (result: Result<Blob>) => void;
}

const edits: FileEdits = {
  ...{ revision: 1, current: 1, editedAt: 100 },
  look: { thumbnail: 'eeeeeeee', preview: 'ffffffff', ratio: 0.8, color: 0 },
};
const problem = (code: ErrorCode) => failed(new AppError({ code, stage: 'test', message: '' }));

let previews: Store<{ opened: ReadonlyMap<string, Opened> }>;
let looks: Store<{ photo: string | null; own: ReadonlyMap<string, EditedPicture> }>;
let plain: Store<{ made: ReadonlyMap<string, Blob> }>;
let editing: Store<EditStatus>;
/** The pictures that are not made yet. */
let asked: Asked[];
/** Addresses that do not load. */
let missing: Set<string>;
let loaded: string[];
/** Why these do not load. */
let why: ErrorCode;
/** Whether the originals are on this device. */
let isHere: boolean;
let viewer: FileViewer<Image>;

/** Without `change`, nobody has edited anything, and only the JPG has a picture. */
function setPhoto(
  id: string,
  jpg: object = {},
  raw: object = {},
  change: Partial<Opened> = {},
): void {
  const files = [JPG, RAW].map((hash): ShownFile => {
    const kind = hash === RAW ? 'raw' : 'jpeg';
    return { name: hash, hash, kind, size: 1, details: {}, state: 'stored', copy: null };
  });
  const photo = {
    ...{ id, preview: 'bbbbbbbb', originalPreview: 'bbbbbbbb', edits: null },
    files: [
      { hash: JPG, displayable: true, edits: null, preview: 'bbbbbbbb', ...jpg },
      { hash: RAW, displayable: true, edits: null, preview: null, ...raw },
    ],
  } as Photo;
  const opened: Opened = {
    ...{ state: 'done', image: null, error: null, photo, files },
    ...{ imported: new Map(), coming: null, source: null, hasFileTime: false, ...change },
  };
  previews.set({ opened: new Map(previews.get().opened).set(id, opened) });
}
const switchTo = async (hash: string) => {
  viewer.switchTo(hash);
  await settle();
};
const make = async (content = 'look') => {
  asked.at(-1)?.answer(ok(new Blob([content])));
  await settle();
};
/** Which file is on the screen, and whose picture that is. */
const sees = () => {
  const { picture, switching, refused } = viewer.store.get();
  const key = picture && `${picture.hash} ${picture.key}`;
  return [viewer.current, key, switching?.hash ?? null, refused?.code ?? null];
};
const edit = async (change: Partial<EditStatus>) => {
  editing.set({ photo: A, ...change });
  await settle();
};

beforeEach(() => {
  mock.method(console, 'warn', () => {});
  previews = new Store({ opened: new Map() });
  looks = new Store<ReturnType<typeof looks.get>>({ photo: A, own: new Map() });
  plain = new Store<ReturnType<typeof plain.get>>({ made: new Map() });
  editing = new Store(NOTHING);
  [asked, missing, loaded, why, isHere] = [[], new Set(), [], 'OFFLINE', false];
  viewer = new FileViewer<Image>({
    ...{ previews: { store: previews }, looks: { store: looks }, editing },
    plain: {
      ...{ store: plain, send: async () => {} },
      add: (hash, blob) => plain.set({ made: new Map(plain.get().made).set(hash, blob) }),
    },
    settle: async () => {},
    loadImage: async (url) => {
      loaded.push(url);
      return missing.has(url) ? null : { naturalWidth: 3, naturalHeight: 2, url };
    },
    tryDevelop: (photo, { hash }, report, { signal }, mayDownload) =>
      new Promise((answer) => {
        if (!mayDownload && !isHere) return answer(problem('DEVICE_FILE_MISSING'));
        asked.push({ photo, hash, report, signal, answer });
      }),
    whyNot: async () => why,
    newIdOf: (photo) => (photo === A ? RENAMED : null),
  });
  setPhoto(A);
  setPhoto(B);
  viewer.open(A);
});

test('the first look at a RAW takes a moment, and then both are there at once', async () => {
  assert.deepEqual(sees(), [JPG, null, null, null]);
  await switchTo(RAW);
  asked[0]?.report({ step: 'downloading', done: 1, all: 5 });
  const progress = { hash: RAW, step: 'downloading', done: 1, all: 5 };
  assert.deepEqual(viewer.store.get().switching, progress);
  // Until then, the last one stays.
  assert.deepEqual(sees(), [JPG, null, RAW, null]);
  await make();
  assert.deepEqual(sees(), [RAW, 'raw plain', null, null]);
  assert.equal(viewer.store.get().picture?.ratio, 1.5);
  await switchTo(JPG);
  assert.deepEqual(sees(), [JPG, null, null, null]);
  await switchTo(RAW);
  assert.deepEqual(sees(), [RAW, 'raw plain', null, null]);
  assert.equal(asked.length, 1);
});

test('what another device has made needs no original', async () => {
  setPhoto(A, {}, { preview: 'cccccccc' });
  await switchTo(RAW);
  assert.deepEqual(sees(), [RAW, 'raw plain', null, null]);
  assert.deepEqual(loaded, [previewPath(A, 'cccccccc')]);
  // The next time it does not load, perhaps only for a moment.
  await switchTo(JPG);
  missing.add(previewPath(A, 'cccccccc'));
  for (const code of ['OFFLINE', 'CLOUD_UNAVAILABLE', 'STORAGE_FAILED'] as const) {
    why = code;
    await switchTo(RAW);
    assert.deepEqual(sees(), [JPG, null, null, code]);
  }
  assert.equal(asked.length, 0);
  why = 'NOT_FOUND';
  await switchTo(RAW);
  assert.equal(asked.length, 1);
});

test('nothing changes after someone has stopped it, or looks at another photo', async () => {
  await switchTo(RAW);
  viewer.cancel();
  assert.equal(asked[0]?.signal.aborted, true);
  await make();
  assert.deepEqual(sees(), [JPG, null, null, null]);
  plain.set({ made: new Map() });
  // The file on the screen does the same.
  await switchTo(RAW);
  await switchTo(JPG);
  await make();
  assert.deepEqual(sees(), [JPG, null, null, null]);
  plain.set({ made: new Map() });
  await switchTo(RAW);
  looks.set({ photo: B });
  viewer.open(B);
  await make();
  assert.equal(asked[2]?.signal.aborted, true);
  assert.deepEqual(sees(), [JPG, null, null, null]);
  // The choice is not remembered either.
  viewer.open(A);
  assert.deepEqual(sees(), [JPG, null, null, null]);
});

test('when it does not work, the last file stays, with the reason', async () => {
  for (const code of ['OFFLINE', 'RAW_UNSUPPORTED'] as const) {
    await switchTo(RAW);
    asked.at(-1)?.answer(problem(code));
    await settle();
    assert.deepEqual(sees(), [JPG, null, null, code]);
    // More news of the photo do not start it again.
    setPhoto(A);
    await settle();
  }
  assert.equal(asked.length, 2);
  setPhoto(A, {}, { edits });
  missing.add(previewPath(A, 'bbbbbbbb'));
  await switchTo(JPG);
  assert.deepEqual(sees(), [RAW, null, null, 'OFFLINE']);
  viewer.cancel();
  assert.deepEqual(sees(), [RAW, null, null, null]);
});

test('files with edits are shown with their own', async () => {
  const other = { ...edits, editedAt: 50 };
  setPhoto(A, { edits: { ...other, look: { ...edits.look, thumbnail: 'dddddddd' } } }, { edits });
  assert.deepEqual(sees(), [RAW, null, null, null]);
  await switchTo(JPG);
  assert.deepEqual(sees(), [JPG, 'jpg dddddddd', null, null]);
  assert.equal(viewer.store.get().picture?.ratio, 0.8);
  // Another device goes on with it.
  setPhoto(A, { edits: { ...edits, editedAt: 60 } }, { edits });
  await settle();
  assert.deepEqual(sees(), [JPG, 'jpg eeeeeeee', null, null]);
  // An image that does not load has no original to fall back to.
  missing.add(previewPath(A, 'ffffffff'));
  setPhoto(A, {}, { edits: { ...edits, look: null } });
  setPhoto(A, { edits }, { edits: { ...edits, editedAt: 200 } });
  await switchTo(RAW);
  await switchTo(JPG);
  assert.deepEqual(sees().slice(2), [null, 'OFFLINE']);
  assert.equal(asked.length, 0);
});

test('whoever has edited another file goes on looking at it', async () => {
  await switchTo(RAW);
  // The editor brings the original itself.
  await edit({ step: 'preparing' });
  assert.equal(asked[0]?.signal.aborted, true);
  assert.deepEqual(sees(), [JPG, null, null, null]);
  await edit({ step: 'open', file: JPG });
  await edit({ file: RAW });
  assert.equal(asked.length, 1);
  const look = { ...lookOf(1), step: 's', madeAt: 0, editedAt: 300 };
  // Both have edits, and the JPG was edited later.
  const [raw, jpg] = [
    { ...look, isOriginal: false },
    { ...look, isOriginal: false, editedAt: 400 },
  ];
  looks.set({ own: new Map([[RAW, raw]]) });
  await settle();
  looks.set({
    own: new Map([
      [RAW, raw],
      [JPG, jpg],
    ]),
  });
  await settle();
  await edit({ step: 'idle' });
  const key = raw.thumbnail.hash.slice(0, 8);
  assert.deepEqual(sees(), [RAW, `raw ${key}`, null, null]);
});

test('a RAW that was opened without an edit is developed when the editor has not drawn it', async () => {
  isHere = true;
  await edit({ step: 'open', file: RAW });
  assert.deepEqual(
    [viewer.needs(RAW), viewer.needs(JPG), viewer.needs('other')],
    [true, false, false],
  );
  assert.equal(asked.length, 0);
  await edit({ step: 'idle' });
  assert.equal(asked.length, 1);
  await make();
  assert.deepEqual(sees(), [RAW, 'raw plain', null, null]);
});

test('another id for the same photo changes nothing', async () => {
  await switchTo(RAW);
  await make();
  setPhoto(RENAMED);
  viewer.open(RENAMED);
  assert.deepEqual(sees(), [RAW, 'raw plain', null, null]);
});

/** Someone looks at the edited RAW, and then another device resets it. */
async function resetElsewhere(): Promise<void> {
  setPhoto(A, { edits: { ...edits, editedAt: 200 } }, { edits });
  await switchTo(RAW);
  assert.deepEqual(sees(), [RAW, 'raw eeeeeeee', null, null]);
  setPhoto(A, { edits: { ...edits, editedAt: 200 } }, { edits: { ...edits, look: null } });
  await settle();
}

test('what nobody has asked for downloads no original', async () => {
  await resetElsewhere();
  assert.equal(asked.length, 0);
  assert.deepEqual(sees(), [JPG, null, null, null]);
  // Whoever taps on it does ask.
  await switchTo(RAW);
  assert.equal(asked.length, 1);
});

test('what nobody has asked for does not start again after someone has stopped it', async () => {
  isHere = true;
  await resetElsewhere();
  asked[0]?.report({ step: 'preparing' });
  viewer.cancel();
  assert.deepEqual(sees(), [JPG, null, null, null]);
  setPhoto(A, { edits: { ...edits, editedAt: 200 } }, { edits: { ...edits, look: null } });
  await settle();
  assert.equal(asked.length, 1);
});

test('the file on the screen is the one to edit, chosen or not', async () => {
  // Someone has reset the RAW, and nobody has edited the JPG.
  setPhoto(A, {}, { edits: { ...edits, current: 2, look: null } });
  assert.deepEqual([viewer.current, await viewer.findCurrent(A)], [JPG, JPG]);
  await switchTo(RAW);
  await make();
  assert.deepEqual([viewer.current, await viewer.findCurrent(A)], [RAW, RAW]);
  // The choice is only about this photo.
  assert.equal(await viewer.findCurrent(B), JPG);
});

test('a picture from this device counts as the file that it shows', async () => {
  setPhoto(A, {}, {}, { source: fromImport(RAW) });
  assert.equal(viewer.current, RAW);
  await switchTo(JPG);
  assert.deepEqual(sees(), [JPG, 'jpg plain', null, null]);
  // The same after a reset that the cloud has not heard of.
  const reset = { ...lookOf(0), step: 's', madeAt: 0, editedAt: 300, isOriginal: true };
  viewer.open(null);
  looks.set({ photo: A, own: new Map([[RAW, reset]]) });
  setPhoto(A, {}, {}, { source: nameOf(reset.preview) });
  viewer.open(A);
  assert.equal(viewer.current, RAW);
});

test('before a logout, it waits until nothing is on its way, and keeps nothing of it', async () => {
  await switchTo(RAW);
  let isClosed = false;
  void viewer.close().then(() => (isClosed = true));
  await settle();
  assert.deepEqual([asked[0]?.signal.aborted, isClosed], [true, false]);
  await make();
  assert.deepEqual([isClosed, plain.get().made.size], [true, 0]);
});
