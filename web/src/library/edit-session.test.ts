// From a photo that is looked at to one that is edited, and back. The edits are
// kept by the real `DevicePhotos` on a device in memory, see device/testing.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import type { FileKind, Photo } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { Device, type Tab } from '../device/testing/device.ts';
import { createBegin } from '../diagnostics/operation.ts';
import { Exporter } from '../export.ts';
import { addStep, newHistory } from '../history.ts';
import { sha256 } from '../import/testing/cloud.ts';
import { defaultParams } from '../params.ts';
import { Store } from '../store.ts';
import type { Syncer } from '../sync/syncer.ts';
import { FakeClock } from '../testing/clock.ts';
import { file as decoder, gpus, settle } from '../testing/edit-page.ts';
import { address, closeNext, openPanel, openPhoto, switchPhoto } from './address.ts';
import { EditPlace, EditSession } from './edit-session.ts';
import { editing, NOTHING } from './edit-status.ts';
import type { ShownFile } from './files.ts';
import type { Opened } from './preview-loader.ts';
import { type FakeHistory, visit, openNow } from './testing/history.ts';

const ids = [1, 2, 3, 4].map((digit) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`);
/** A and B have a RAW, C only has a GIF. The content of an original is its name. */
const [A, B, C, RENAMED] = ids as [string, string, string, string];
const hashOf = (content: string) => sha256(new TextEncoder().encode(content));

const KINDS: Record<string, FileKind> = { jpg: 'jpeg', dng: 'raw', orf: 'raw' };
const shown = (name: string, change: Partial<ShownFile> = {}): ShownFile => ({
  ...{ name, hash: hashOf(name), size: name.length, details: {}, state: 'stored', copy: null },
  kind: KINDS[name.split('.')[1] ?? ''] ?? 'other',
  ...change,
});
const opened = (files: ShownFile[] | null, change: Partial<Opened> = {}): Opened => ({
  ...{ state: 'done', image: null, error: null, photo: null, hasFileTime: false, files },
  imported: new Map(),
  ...change,
});

let device: Device;
let tab: Tab;
let session: EditSession;
let history: FakeHistory;
let previews: Store<{ opened: ReadonlyMap<string, Opened> }>;
/** Every original that was asked for. */
let fetched: string[];
/** What the next ones wait for, and why they fail. */
let network: { before: Promise<void> | null; problem: ErrorCode | null; content: string | null };
/** What the import still has. */
let copies: Map<string, string>;
/** Resolves to why nobody knows what waits on this device. */
let queueKnown: Promise<ErrorCode | null>;
/** The ids that the server has replaced. */
let renamed: Map<string, string>;
let engine: Promise<Result<null>>;
/** What was asked about the steps in the cloud, and the answer. */
let prepared: { id: string; isHere: boolean; isEdited: boolean }[];
let cloud: Awaited<ReturnType<Syncer['tryPrepare']>>;
let pulled: string[];
/** The file whose edits the library shows, by its photo. */
let shownFiles: Map<string, string>;
/** The file that someone looks at, by its photo. */
let viewedFiles: Map<string, string>;
let stop: () => void;
/** The diagnostic records. */
let records: DiagnosticEvent[];
let clock: FakeClock;
let exporter: Exporter;

const status = () => editing.get();
const setPhoto = (id: string, photo: Opened) =>
  previews.set({ opened: new Map(previews.get().opened).set(id, photo) });
const start = async (id: string) => {
  void session.start(id);
  await rest();
};
/** Some of it takes one step after the other. */
const rest = async () => {
  for (let i = 0; i < 4; i++) await settle();
};

beforeEach(async () => {
  mock.method(console, 'warn', () => {});
  Object.assign(decoder, { problem: null, before: null, kind: 'raw' });
  history = visit();
  openPhoto(A);
  editing.set(NOTHING);
  previews = new Store({
    opened: new Map([
      [A, opened([shown('a.jpg'), shown('a.dng')])],
      [B, opened([shown('b.dng')])],
      [C, opened([shown('c.gif')])],
    ]),
  });
  fetched = [];
  network = { before: null, problem: null, content: null };
  copies = new Map();
  queueKnown = Promise.resolve(null);
  renamed = new Map();
  prepared = [];
  pulled = [];
  records = [];
  clock = new FakeClock(0);
  shownFiles = new Map();
  // Most of this is about a RAW that has to be downloaded.
  viewedFiles = new Map([[A, hashOf('a.dng')]]);
  cloud = ok({ cloud: null, mayBeOld: false });
  engine = Promise.resolve(ok(null));
  device = new Device();
  const place = new EditPlace();
  tab = await device.open('', true, place);
  exporter = new Exporter(tab.editor, { save() {}, canShare: () => false, share: async () => {} });
  stop = () => {};
  session = new EditSession(
    {
      status: editing,
      device: tab.photos,
      address: {
        get: () => address.get(),
        // The next test has another session at the same address.
        subscribe: (listener) => (stop = address.subscribe(listener)),
      },
      // How it works is tested with the sync.
      sync: {
        tryPrepare: async (id, asked) => {
          prepared.push({ id, ...asked });
          return cloud;
        },
        pull: async (id) => void pulled.push(id),
      },
      ...{ openPanel, openPhoto, switchPhoto, closeNext },
      previews: { store: previews, retry() {}, whenQueueIsKnown: () => queueKnown },
      shownFile: async (id) => shownFiles.get(id) ?? null,
      viewedFile: (id) => viewedFiles.get(id) ?? null,
      newIdOf: (id) => renamed.get(id) ?? null,
      tryStartEngine: () => engine,
      readCopy: async (copy, name) => {
        const content = copies.get(copy);
        return content === undefined ? null : new File([content], name);
      },
      tryFetch: async (_, { name, size }, onBytes, signal): Promise<Result<File>> => {
        fetched.push(name);
        onBytes(1);
        const aborted = new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve()),
        );
        await Promise.race([network.before, aborted]);
        const code = signal.aborted ? 'OFFLINE' : network.problem;
        if (code) return failed(new AppError({ code, stage: 'test', message: '' }));
        onBytes(size);
        return ok(new File([network.content ?? name], name));
      },
      getOutcome: () => ({
        error: tab.state.open?.problem ?? tab.editor.state.error?.code ?? null,
        timings: tab.editor.state.timings,
      }),
      begin: createBegin((event) => records.push(event), clock),
      ...{ clock, exporter },
    },
    place,
  );
});
afterEach(() => {
  stop();
  assert.deepEqual(tab.bugs, []);
  mock.restoreAll();
});

const isEditing = (id: string) => {
  assert.deepEqual(openNow(), { photo: id, panel: 'edit' });
  assert.deepEqual([status().photo, status().step], [id, 'open']);
  assert.notEqual(tab.editor.state.photo, null);
};
const isLooking = (id: string, error: ErrorCode | null = null) => {
  assert.deepEqual(openNow(), { photo: id, panel: null });
  assert.deepEqual([status().step, status().error], ['idle', error]);
  assert.equal(tab.state.open, null);
  assert.equal(tab.editor.state.photo, null);
};

test('the RAW is downloaded once, and its steps are there the next time', async () => {
  const slow = Promise.withResolvers<void>();
  network.before = slow.promise;
  await start(A);
  // Until it is here, the photo is only looked at.
  assert.deepEqual(openNow(), { photo: A, panel: null });
  const progress = { photo: A, step: 'downloading', done: 1, all: 5 } as const;
  assert.deepEqual(status(), { ...NOTHING, ...progress });
  slow.resolve();
  await rest();
  isEditing(A);
  await tab.edit(0.5);
  closeNext();
  await rest();
  isLooking(A);
  await start(A);
  isEditing(A);
  assert.equal(tab.params.exposure, 0.5);
  assert.deepEqual(fetched, ['a.dng']);
  // The first entry is the library, then the photo, then editing.
  assert.equal(history.entries.length, 3);
});

test('a cancelled download leaves nothing behind', async () => {
  network.before = new Promise(() => {});
  await start(A);
  session.cancel();
  await rest();
  isLooking(A);
  network.before = null;
  await start(A);
  isEditing(A);
});

test('someone who cancels while the photo is prepared does not see it later', async () => {
  const slow = Promise.withResolvers<void>();
  decoder.before = slow.promise;
  await start(A);
  assert.equal(status().step, 'preparing');
  session.cancel();
  slow.resolve();
  await rest();
  isLooking(A);
  assert.equal(device.files.size, 0);
});

test('the download ends when someone looks at another photo', async () => {
  network.before = new Promise(() => {});
  await start(A);
  switchPhoto(B);
  await rest();
  assert.equal(status().step, 'idle');
  assert.deepEqual(openNow(), { photo: B, panel: null });
  assert.equal(device.files.size, 0);
});

test('a broken connection and wrong content lead back to the photo, with the reason', async () => {
  network.problem = 'OFFLINE';
  await start(A);
  isLooking(A, 'OFFLINE');
  Object.assign(network, { problem: null, content: 'other' });
  await start(A);
  isLooking(A, 'ORIGINAL_CORRUPT');
  assert.equal(device.files.size, 0);
  assert.equal(device.stored.size, 0);
  network.content = null;
  await start(A);
  isEditing(A);
});

test('a photo that waits for its upload uses the file of the import', async () => {
  setPhoto(A, opened([shown('a.dng', { state: 'waiting', copy: 'queued' })]));
  copies.set('queued', 'a.dng');
  await start(A);
  isEditing(A);
  assert.deepEqual(fetched, []);
  // The upload is over, so the import has removed it.
  copies.clear();
  await tab.edit(1);
  closeNext();
  await rest();
  await start(A);
  assert.equal(tab.params.exposure, 1);
  assert.deepEqual(fetched, []);
});

test('a file that the import has just removed is downloaded', async () => {
  setPhoto(A, opened([shown('a.dng', { copy: 'queued' })]));
  await start(A);
  isEditing(A);
  assert.deepEqual(fetched, ['a.dng']);
});

test('the next photo is edited too, and one that nothing opens is only looked at', async () => {
  await start(A);
  await tab.edit(0.5);
  switchPhoto(B);
  await rest();
  isEditing(B);
  assert.equal(tab.params.exposure, 0);
  switchPhoto(A);
  await rest();
  isEditing(A);
  assert.equal(tab.params.exposure, 0.5);
  switchPhoto(C);
  await rest();
  isLooking(C);
  assert.deepEqual(fetched, ['a.dng', 'b.dng']);
});

test('when the next photo cannot be downloaded, it is looked at', async () => {
  await start(A);
  network.problem = 'OFFLINE';
  switchPhoto(B);
  await rest();
  isLooking(B, 'OFFLINE');
});

test('going on quickly only opens the last photo', async () => {
  await start(A);
  switchPhoto(B);
  switchPhoto(A);
  switchPhoto(B);
  await rest();
  await rest();
  isEditing(B);
});

test('another panel ends the editing', async () => {
  await start(A);
  openPanel('info');
  await rest();
  assert.deepEqual(openNow(), { photo: A, panel: 'info' });
  assert.equal(tab.state.open, null);
});

test('forward in the history edits it again', async () => {
  await start(A);
  closeNext();
  await rest();
  isLooking(A);
  history.go(1);
  await rest();
  isEditing(A);
});

test('back closes what is over the photo first', async () => {
  await start(A);
  tab.hasOverlay = true;
  history.go(-1);
  await rest();
  isEditing(A);
  history.go(-1);
  await rest();
  isLooking(A);
});

test('steps that cannot be stored are not left without a question', async () => {
  await start(A);
  device.writeProblem = 'DEVICE_STORAGE_FAILED';
  await tab.edit(0.5);
  for (const leave of [() => history.go(-1), () => switchPhoto(B)]) {
    leave();
    await rest();
    assert.equal(tab.state.question, 'leave');
    isEditing(A);
    tab.photos.answer('no');
    await rest();
    isEditing(A);
    assert.equal(tab.params.exposure, 0.5);
  }
  history.go(-1);
  await rest();
  tab.photos.answer('yes');
  await rest();
  isLooking(A);
});

test('another id for the same photo changes nothing for who edits it', async () => {
  await start(A);
  tab.step(0.5);
  setPhoto(RENAMED, opened([shown('a.dng')]));
  switchPhoto(RENAMED);
  await rest();
  isEditing(RENAMED);
  assert.deepEqual(tab.steps, ['打開照片', '曝光 0.5']);
  assert.equal(tab.editor.state.opened, 1);
  closeNext();
  await rest();
  isLooking(RENAMED);
});

test('another id while the photo is prepared does not end it', async () => {
  const files = [shown('a.dng', { state: 'waiting', copy: 'queued' })];
  setPhoto(A, opened([shown('a.jpg')], { state: 'loading' }));
  copies.set('queued', 'a.dng');
  await start(A);
  renamed.set(A, RENAMED);
  previews.set({ opened: new Map([[RENAMED, opened(null, { state: 'loading' })]]) });
  switchPhoto(RENAMED);
  setPhoto(RENAMED, opened(files));
  await rest();
  isEditing(RENAMED);
});

test('after a reload, it waits until the import knows what it still has', async () => {
  const queue = Promise.withResolvers<null>();
  queueKnown = queue.promise;
  copies.set('queued', 'a.dng');
  setPhoto(A, opened([shown('a.dng', { state: 'waiting' })]));
  await start(A);
  assert.equal(status().step, 'preparing');
  setPhoto(A, opened([shown('a.dng', { state: 'waiting', copy: 'queued' })]));
  queue.resolve(null);
  await rest();
  isEditing(A);
  assert.deepEqual(fetched, []);
});

test('someone can stop waiting for the import, and edit another photo', async () => {
  queueKnown = new Promise(() => {});
  setPhoto(A, opened([shown('a.dng', { state: 'waiting' })]));
  await start(A);
  session.cancel();
  isLooking(A);
  switchPhoto(B);
  await start(B);
  isEditing(B);
});

test('when the import cannot be read, nobody says that the original is elsewhere', async () => {
  queueKnown = Promise.resolve('DEVICE_STORAGE_FAILED');
  network.problem = 'ORIGINAL_ELSEWHERE';
  setPhoto(A, opened([shown('a.dng', { state: 'waiting' })]));
  await start(A);
  isLooking(A, 'DEVICE_STORAGE_FAILED');
});

test('without an engine, the download does not go on', async () => {
  network.before = new Promise(() => {});
  const starting = Promise.withResolvers<Result<null>>();
  engine = starting.promise;
  await start(A);
  assert.equal(status().step, 'downloading');
  starting.resolve(failed(new AppError({ code: 'GPU_UNAVAILABLE', stage: 'test', message: '' })));
  await rest();
  isLooking(A, 'GPU_UNAVAILABLE');
});

test('it waits until the files of the photo are known', async () => {
  setPhoto(A, opened([shown('a.jpg')], { state: 'loading' }));
  await start(A);
  assert.equal(status().step, 'preparing');
  setPhoto(A, opened([shown('a.jpg'), shown('a.dng')]));
  await rest();
  isEditing(A);
});

test('without a RAW, the image is edited', async () => {
  decoder.kind = 'image';
  setPhoto(C, opened([shown('c.jpg')]));
  switchPhoto(C);
  await start(C);
  isEditing(C);
  assert.deepEqual(fetched, ['c.jpg']);
});

/** What the cloud says about a photo whose JPG was edited. */
const editedJpg = () => {
  const edits = { file: hashOf('a.jpg'), revision: 1, current: 1, isShown: true };
  return opened([shown('a.jpg'), shown('a.dng')], { photo: { edits } as Photo });
};

test('a JPG that was edited stays the one, also when there is a RAW', async () => {
  viewedFiles.clear();
  decoder.kind = 'image';
  setPhoto(A, editedJpg());
  await start(A);
  isEditing(A);
  assert.deepEqual(fetched, ['a.jpg']);
});

test('a RAW that was just imported waits until it is known which file was edited', async () => {
  viewedFiles.clear();
  decoder.kind = 'image';
  copies.set('queued', 'a.dng');
  const raw = shown('a.dng', { state: 'waiting', copy: 'queued' });
  setPhoto(A, opened([raw], { state: 'loading' }));
  await start(A);
  assert.equal(status().step, 'preparing');
  setPhoto(A, editedJpg());
  await rest();
  isEditing(A);
  assert.deepEqual(fetched, ['a.jpg']);
});

test('without a network, a RAW on this device is enough', async () => {
  copies.set('queued', 'a.dng');
  const raw = shown('a.dng', { state: 'waiting', copy: 'queued' });
  const error = new AppError({ code: 'OFFLINE', stage: 'test', message: '' });
  setPhoto(A, opened([raw], { state: 'failed', error }));
  await start(A);
  isEditing(A);
});

test('a JPG that was only edited here stays the one when a RAW comes', async () => {
  viewedFiles.clear();
  decoder.kind = 'image';
  setPhoto(A, opened([shown('a.jpg')]));
  await start(A);
  await tab.edit(0.5);
  closeNext();
  await rest();
  setPhoto(A, opened([shown('a.jpg'), shown('a.dng')]));
  await start(A);
  isEditing(A);
  assert.equal(tab.params.exposure, 0.5);
  assert.deepEqual(fetched, ['a.jpg']);
});

test('a photo that another tab edits says so, and can be taken over', async () => {
  const other = await device.open();
  await other.choose('a.dng');
  await other.edit(0.5);
  await start(A);
  assert.deepEqual(openNow(), { photo: A, panel: 'edit' });
  assert.equal(tab.state.open?.problem, 'EDITED_ELSEWHERE');
  void tab.photos.takeOver(hashOf('a.dng'));
  await rest();
  isEditing(A);
  assert.equal(tab.params.exposure, 0.5);
});

test('an original that is gone after all is downloaded once more', async () => {
  await start(A);
  await tab.edit(0.5);
  closeNext();
  await rest();
  const { files } = device;
  const [[name, original] = ['', new File([], '')]] = files;
  // Between the look for it and its use.
  mock.method(tab.photos, 'isHere', async () => {
    files.delete(name);
    return original !== undefined;
  });
  await start(A);
  assert.equal(tab.state.open?.problem, 'DEVICE_FILE_MISSING');
  mock.restoreAll();
  mock.method(console, 'warn', () => {});
  const slow = Promise.withResolvers<void>();
  network.before = slow.promise;
  void session.restart();
  await rest();
  // What was wrong does not stay over the progress.
  assert.equal(tab.state.open, null);
  assert.deepEqual([address.get().panel, status().step], ['edit', 'downloading']);
  slow.resolve();
  await rest();
  isEditing(A);
  assert.equal(tab.params.exposure, 0.5);
});

/** What the library says about a photo that was edited on another device. */
const editedElsewhere = (file: string) =>
  ({ edits: { file, revision: 1, current: 1 } }) as Opened['photo'];

test('a photo begins with the steps of the cloud', async () => {
  const made = { by: { device: 'phone', kind: 'phone' }, at: 1 } as const;
  const params = { ...defaultParams(), exposure: 0.5 };
  const history = addStep(newHistory(defaultParams()), '曝光 0.5', params, made);
  const { promise, resolve } = Promise.withResolvers<void>();
  network.before = promise;
  cloud = ok({
    cloud: { library: 'l', revision: 1, write: 'w', history, editedAt: 1, pictured: null },
    mayBeOld: false,
  });
  await start(A);
  // During a long download, another device may go on.
  assert.deepEqual(prepared, []);
  resolve();
  await rest();
  assert.deepEqual(prepared, [{ id: hashOf('a.dng'), isHere: false, isEdited: false }]);
  isEditing(A);
  assert.equal(tab.params.exposure, 0.5);
  assert.deepEqual(pulled, []);
});

test('when its steps do not arrive, the photo is not opened', async () => {
  setPhoto(B, opened([shown('b.dng')], { photo: editedElsewhere(hashOf('b.dng')) }));
  openPhoto(B);
  cloud = failed(new AppError({ code: 'OFFLINE', stage: 'test', message: '' }));
  await start(B);
  assert.equal(prepared[0]?.isEdited, true);
  isLooking(B, 'OFFLINE');
  assert.equal(device.stored.size, 0);
});

test('of two RAWs, it is the one that was edited before', async () => {
  const files = [shown('b.dng'), shown('b.orf')];
  setPhoto(B, opened(files, { photo: editedElsewhere(hashOf('b.orf')) }));
  openPhoto(B);
  await start(B);
  isEditing(B);
  assert.deepEqual(fetched, ['b.orf']);
});

test('steps that may be old are asked for again once the photo is open', async () => {
  await start(A);
  closeNext();
  await rest();
  cloud = ok({ cloud: null, mayBeOld: true });
  await start(A);
  assert.equal(prepared[1]?.isHere, true);
  assert.deepEqual(pulled, [hashOf('a.dng')]);
});

test('the file that the library shows is edited first', async () => {
  viewedFiles.clear();
  decoder.kind = 'image';
  // Another one was edited later, but nothing is left of that.
  setPhoto(A, { ...editedJpg(), photo: editedElsewhere(hashOf('a.dng')) });
  shownFiles.set(A, hashOf('a.jpg'));
  await start(A);
  isEditing(A);
  assert.deepEqual(fetched, ['a.jpg']);
});

test('without edits, it is the file that someone looks at, or else that of the library', async () => {
  decoder.kind = 'image';
  viewedFiles.clear();
  await start(A);
  closeNext();
  await rest();
  assert.deepEqual(fetched, ['a.jpg']);
  viewedFiles.set(A, hashOf('a.dng'));
  shownFiles.set(A, hashOf('a.jpg'));
  await start(A);
  isEditing(A);
  assert.deepEqual(fetched, ['a.jpg', 'a.dng']);
});

// -- Another file of the photo --

const JPG = hashOf('a.jpg');
const RAW = hashOf('a.dng');
const switchTo = async (hash: string) => {
  void session.switchTo(hash);
  await rest();
};
/** Which file is edited, with how much exposure, and what someone hears about the other one. */
const isEditingFile = (hash: string, exposure: number, refused: ErrorCode | null = null) => {
  isEditing(A);
  assert.equal(tab.state.open?.id, hash);
  assert.equal(tab.params.exposure, exposure);
  assert.equal(status().file, hash);
  assert.equal(status().switching, null);
  assert.equal(status().refused?.code ?? null, refused);
};

test('each file of a photo has its own steps', async () => {
  await start(A);
  await tab.edit(0.5);
  decoder.kind = 'image';
  await switchTo(JPG);
  isEditingFile(JPG, 0);
  await tab.edit(1);
  await tab.edit(2);
  decoder.kind = 'raw';
  await switchTo(RAW);
  isEditingFile(RAW, 0.5);
  assert.deepEqual(tab.steps, ['打開照片', '曝光 0.5']);
  decoder.kind = 'image';
  await switchTo(JPG);
  isEditingFile(JPG, 2);
  assert.deepEqual(fetched, ['a.dng', 'a.jpg']);
  // It is all one entry of the history.
  assert.equal(history.entries.length, 3);
  // The library is told about both.
  assert.deepEqual(new Set(tab.looks.map(([hash]) => hash)), new Set([JPG, RAW]));
  assert.equal(session.photoOf(JPG), A);
});

test('until the other file is here, someone can go on with this one', async () => {
  await start(A);
  const slow = Promise.withResolvers<void>();
  network.before = slow.promise;
  await switchTo(JPG);
  assert.deepEqual(status().switching, { hash: JPG, step: 'downloading', done: 1, all: 5 });
  await tab.edit(0.5);
  isEditing(A);
  assert.equal(tab.state.open?.id, RAW);
  // Once more changes nothing.
  await switchTo(JPG);
  assert.deepEqual(fetched, ['a.dng', 'a.jpg']);
  slow.resolve();
  await rest();
  isEditingFile(JPG, 0);
  await switchTo(RAW);
  isEditingFile(RAW, 0.5);
});

test('someone who does not want to wait for the other file stays with this one', async () => {
  await start(A);
  await tab.edit(0.5);
  for (const stop of [() => session.cancel(), () => void session.switchTo(RAW)]) {
    network.before = new Promise(() => {});
    await switchTo(JPG);
    stop();
    await rest();
    isEditingFile(RAW, 0.5);
  }
  // Also when it is already being decoded.
  network.before = null;
  const slow = Promise.withResolvers<void>();
  decoder.before = slow.promise;
  await switchTo(JPG);
  assert.equal(status().switching?.step, 'loading');
  session.cancel();
  slow.resolve();
  await rest();
  isEditingFile(RAW, 0.5);
  assert.equal(device.files.size, 1);
  await tab.edit(1);
  isEditingFile(RAW, 1);
});

test('without a network, only a file on this device can take the place of another', async () => {
  await start(A);
  await tab.edit(0.5);
  await switchTo(JPG);
  await switchTo(RAW);
  setPhoto(A, opened([shown('a.jpg'), shown('a.dng'), shown('a.tif')]));
  network.problem = 'OFFLINE';
  await switchTo(hashOf('a.tif'));
  isEditingFile(RAW, 0.5, 'OFFLINE');
  await switchTo(JPG);
  isEditingFile(JPG, 0);
  // The network is back.
  network.problem = null;
  await switchTo(hashOf('a.tif'));
  isEditingFile(hashOf('a.tif'), 0);
});

test('a file that cannot be opened leaves the edits of this one alone', async () => {
  await start(A);
  await tab.edit(0.5);
  decoder.problem = 'IMAGE_CORRUPT';
  await switchTo(JPG);
  isEditingFile(RAW, 0.5, 'IMAGE_CORRUPT');
  decoder.problem = null;
  network.content = 'something else';
  await switchTo(JPG);
  isEditingFile(RAW, 0.5, 'ORIGINAL_CORRUPT');
  assert.equal(tab.editor.state.error, null);
  await tab.edit(1);
  isEditingFile(RAW, 1, 'ORIGINAL_CORRUPT');
  // Someone has read it.
  await switchTo(RAW);
  isEditingFile(RAW, 1);
});

test('the steps of the other file have to arrive before it is shown', async () => {
  await start(A);
  setPhoto(A, {
    ...opened([shown('a.jpg'), shown('a.dng')]),
    photo: {
      files: [
        { hash: JPG, edits: { revision: 1, current: 1, editedAt: 1, look: null } },
        { hash: RAW, edits: null },
      ],
    } as Photo,
  });
  cloud = failed(new AppError({ code: 'OFFLINE', stage: 'test', message: '' }));
  await switchTo(JPG);
  assert.deepEqual(prepared.at(-1), { id: JPG, isHere: false, isEdited: true });
  isEditingFile(RAW, 0, 'OFFLINE');
});

test('of several clicks, the last one counts', async () => {
  await start(A);
  setPhoto(A, opened([shown('a.jpg'), shown('a.dng'), shown('a.tif')]));
  void session.switchTo(JPG);
  void session.switchTo(hashOf('a.tif'));
  void session.switchTo(JPG);
  await rest();
  await rest();
  isEditingFile(JPG, 0);
  await tab.edit(0.5);
  void session.switchTo(RAW);
  void session.switchTo(JPG);
  await rest();
  isEditingFile(JPG, 0.5);
});

test('someone who leaves or goes on during a switch does not come back to it', async () => {
  for (const before of ['network', 'decoder'] as const) {
    await start(A);
    await switchTo(RAW);
    for (const go of [closeNext, () => switchPhoto(B)]) {
      const slow = Promise.withResolvers<void>();
      if (before === 'network') network.before = slow.promise;
      else decoder.before = slow.promise;
      await switchTo(JPG);
      assert.notEqual(status().switching, null);
      go();
      await settle();
      slow.resolve();
      Object.assign(network, { before: null });
      Object.assign(decoder, { before: null });
      await rest();
      await rest();
      assert.equal(status().switching, null);
      if (go === closeNext) isLooking(A);
      else isEditing(B);
      switchPhoto(A);
      await start(A);
      assert.equal(tab.state.open?.id, RAW);
    }
    closeNext();
    await rest();
  }
});

test('steps that cannot be stored are not lost to the other file without a question', async () => {
  await start(A);
  device.writeProblem = 'DEVICE_STORAGE_FAILED';
  await tab.edit(0.5);
  await switchTo(JPG);
  assert.equal(tab.state.question, 'leave');
  tab.photos.answer('no');
  await rest();
  isEditingFile(RAW, 0.5);
  await switchTo(JPG);
  device.writeProblem = null;
  tab.photos.answer('yes');
  await rest();
  isEditingFile(JPG, 0);
});

test('another id for the photo does not stop the way to the other file', async () => {
  await start(A);
  const slow = Promise.withResolvers<void>();
  network.before = slow.promise;
  await switchTo(JPG);
  renamed.set(A, RENAMED);
  setPhoto(RENAMED, opened([shown('a.jpg'), shown('a.dng')]));
  switchPhoto(RENAMED);
  await rest();
  slow.resolve();
  await rest();
  isEditing(RENAMED);
  assert.equal(tab.state.open?.id, JPG);
});

test('a file that another tab edits says so, and the way back is open', async () => {
  const other = await device.open();
  await other.choose('a.jpg');
  await other.edit(1);
  shownFiles.set(A, RAW);
  await start(A);
  await tab.edit(0.5);
  await switchTo(JPG);
  assert.equal(tab.state.open?.problem, 'EDITED_ELSEWHERE');
  assert.equal(tab.editor.state.photo, null);
  await switchTo(RAW);
  isEditingFile(RAW, 0.5);
});

// -- Diagnostic records --

/** How the last photo was opened. */
const lastEnd = () => {
  const end = records.at(-1);
  assert.ok(end?.is === 'end');
  assert.equal(end.work, 'open');
  return end;
};

test('opening a photo records how long each part took', async () => {
  const slow = Promise.withResolvers<void>();
  network.before = slow.promise;
  await start(A);
  clock.goTo(4000);
  slow.resolve();
  await rest();
  isEditing(A);
  const end = lastEnd();
  assert.deepEqual([end.result, end.photo], ['done', hashOf('a.dng').slice(0, 8)]);
  assert.deepEqual([end.downloadMs, end.slowest, end.slowestMs], [4000, 'download', 4000]);
  assert.equal(typeof end.decodeMs, 'number');
  assert.equal(typeof end.drawMs, 'number');
  assert.doesNotMatch(JSON.stringify(records), /a\.dng/);
});

test('a photo that is not opened has the reason in its record', async () => {
  network.problem = 'OFFLINE';
  await start(A);
  assert.deepEqual(
    [lastEnd().result, lastEnd().code, lastEnd().step],
    ['failed', 'OFFLINE', 'download'],
  );
  network.problem = null;
  decoder.problem = 'RAW_CORRUPT';
  await start(A);
  assert.deepEqual([lastEnd().code, lastEnd().step], ['RAW_CORRUPT', 'load']);
  decoder.problem = null;
  network.before = new Promise(() => {});
  await start(A);
  session.cancel();
  await rest();
  assert.equal(lastEnd().result, 'cancelled');
});

/** A slider that someone holds, and what happens when they let go. */
const hold = (exposure: number) => tab.editor.setParams({ ...tab.params, exposure });
const letGo = async () => {
  tab.editor.commit('曝光');
  await rest();
};

test('the other file waits for the end of a drag', async () => {
  await start(A);
  hold(0.5);
  await switchTo(JPG);
  assert.equal(tab.state.open?.id, RAW);
  hold(0.7);
  await letGo();
  isEditingFile(JPG, 0);
  assert.deepEqual(tab.steps, ['打開照片']);
  await switchTo(RAW);
  isEditingFile(RAW, 0.7);
});

test('a drag that ends while the other file is decoded is a step of the last one', async () => {
  await start(A);
  const slow = Promise.withResolvers<void>();
  decoder.before = slow.promise;
  await switchTo(JPG);
  hold(0.5);
  slow.resolve();
  await rest();
  assert.equal(tab.state.open?.id, RAW);
  await letGo();
  isEditingFile(JPG, 0);
  await switchTo(RAW);
  isEditingFile(RAW, 0.5);
  assert.deepEqual(tab.steps, ['打開照片', '曝光']);
});

test('nobody has to let go to stay, to leave or to go on', async () => {
  for (const isDecoding of [false, true]) {
    for (const go of [() => session.cancel(), closeNext, () => switchPhoto(B)]) {
      await start(A);
      await switchTo(RAW);
      const slow = Promise.withResolvers<void>();
      if (isDecoding) {
        decoder.before = slow.promise;
        await switchTo(JPG);
      }
      hold(tab.params.exposure + 0.5);
      if (!isDecoding) await switchTo(JPG);
      slow.resolve();
      decoder.before = null;
      await rest();
      go();
      await rest();
      assert.equal(status().switching, null);
      assert.equal(tab.state.busy, false);
      assert.notEqual(tab.state.open?.id, JPG);
      if (tab.state.open?.id === RAW) await letGo();
      closeNext();
      await rest();
      openPhoto(A);
    }
  }
});

test('a step from the time of decoding that cannot be stored is asked about', async () => {
  await start(A);
  for (const answer of ['no', 'yes'] as const) {
    const slow = Promise.withResolvers<void>();
    decoder.before = slow.promise;
    await switchTo(JPG);
    device.writeProblem = 'DEVICE_FULL';
    tab.step(answer === 'no' ? 0.5 : 0.7);
    slow.resolve();
    await rest();
    assert.equal(tab.state.question, 'leave');
    device.writeProblem = null;
    tab.photos.answer(answer);
    await rest();
    if (answer === 'no') isEditingFile(RAW, 0.5);
  }
  assert.equal(tab.state.open?.id, JPG);
});

test('the file does not change while it is exported', async () => {
  await start(A);
  const slow = Promise.withResolvers<void>();
  network.before = slow.promise;
  await switchTo(JPG);
  exporter.open();
  assert.equal(status().switching, null);
  slow.resolve();
  await rest();
  isEditingFile(RAW, 0);
  await switchTo(JPG);
  isEditingFile(RAW, 0);
  exporter.close();
  await switchTo(JPG);
  isEditingFile(JPG, 0);
});

test('someone who wants to stay when it is too late gets the last file back', async () => {
  for (const stay of [() => void session.switchTo(RAW), () => session.cancel()]) {
    await start(A);
    await switchTo(RAW);
    await tab.edit(0.5);
    const slow = Promise.withResolvers<void>();
    gpus.whileLoading = () => slow.promise;
    await switchTo(JPG);
    // It has already taken the place of the last one.
    assert.equal(tab.state.open?.id, JPG);
    stay();
    slow.resolve();
    gpus.whileLoading = null;
    await rest();
    await rest();
    isEditingFile(RAW, 0.5);
  }
});
