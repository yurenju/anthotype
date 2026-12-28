// Which image an open photo gets, from which place, and what is left of it when
// something changes meanwhile.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import type { Photo, PhotoRow } from '../../../shared/library.ts';
import { tryApi } from '../cloud/api.ts';
import { lookOf } from '../device/testing/device.ts';
import { createBegin } from '../diagnostics/operation.ts';
import { type ImportStatus, imports } from '../import/status.ts';
import { refusal } from '../import/testing/cloud.ts';
import { Device, EVENING } from '../import/testing/device.ts';
import { Store } from '../store.ts';
import { nameOf, type ShownLook } from '../sync/look.ts';
import { FakeClock } from '../testing/clock.ts';
import { PhotoList } from './photo-list.ts';
import { Previews, SLOW_MS } from './preview-loader.ts';

const ids = [1, 2, 3, 4].map((digit) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`);
const [A, B, C, D] = ids as [string, string, string, string];
const row = (id: string): PhotoRow => [id, EVENING, 1500, 0, 'thumb', 1];

function setUp() {
  const device = new Device();
  const { cloud } = device;
  const previews = new Map<string, string | null>(ids.map((id) => [id, 'v1']));
  const revisions = new Map<string, number>();
  const library = new Store({
    list: PhotoList.empty.with(ids.map(row)),
    local: new Map(),
    looks: new Map<string, ShownLook>(),
  });
  const clock = new FakeClock(0);
  const records: DiagnosticEvent[] = [];
  const status = new Store<ImportStatus>({ ...imports.get() });
  const listeners = new Set<() => void>();
  const images: string[] = [];
  /** Of the image that a photo has asked for last. */
  const signals = new Map<string, AbortSignal>();
  /** What this device has kept about photos. */
  const known = new Map<string, Photo>();
  let open: string | null = null;
  let online = () => {};
  /** Photos whose image takes until then. */
  const slow = new Map<string, Promise<void>>();
  /** Photos whose image is there, but takes until then to be decoded. */
  const slowToDecode = new Map<string, Promise<void>>();
  /** Photos that the cloud shows with their edits. */
  const edited = new Set<string>();
  /** The addresses of images that cannot be loaded. */
  const broken = new Set<RegExp>();
  cloud.override(/GET \/api\/photos/, () => {
    const id = cloud.requests.at(-1)?.split('/').at(-1) ?? '';
    const preview = previews.get(id);
    if (preview === undefined) return refusal('NOT_FOUND', 404);
    const edits = edited.has(id) ? { file: HASH, isShown: true } : null;
    const photo = { id, preview, files: [], takenByCamera: true, edits };
    return Response.json(photo as unknown as Photo);
  });
  const loader = new Previews({
    library: {
      get state() {
        return library.get();
      },
      store: library,
      revisionOf: (id) => revisions.get(id) ?? 0,
    },
    queue: {
      files: device.files,
      images: device.images,
      subscribe: (listener) => void listeners.add(listener),
    },
    imports: status,
    address: { get: () => ({ photo: open, panel: null }) },
    switchPhoto: (id) => (open = id),
    tryApi,
    known: {
      find: async (id) => known.get(id) ?? null,
      note: (photo) => void known.set(photo.id, photo),
    },
    loadImage: async (url, signal, onDownload) => {
      device.noteActivity();
      images.push(url.startsWith('blob:') ? 'blob' : url);
      if (url.startsWith('blob:')) {
        await slow.get('blob');
        return image(url);
      }
      const isBroken = [...broken].some((pattern) => pattern.test(url));
      const id = url.split('/')[3] ?? '';
      signals.set(id, signal);
      await slow.get(id);
      if (!isBroken) onDownload?.();
      await slowToDecode.get(id);
      return isBroken || signal.aborted || !cloud.isOnline ? null : image(url);
    },
    onOnline: (work) => (online = work),
    begin: createBegin((event) => records.push(event), clock),
    clock,
  });
  return {
    ...{
      device,
      cloud,
      previews,
      revisions,
      library,
      status,
      images,
      signals,
      slow,
      slowToDecode,
      edited,
      records,
      clock,
      broken,
      loader,
      known,
    },
    get open() {
      return open;
    },
    look: async (...wanted: string[]) => {
      open = wanted[0] ?? null;
      loader.want(wanted);
      // Someone who holds a key passes many photos, so it waits a moment.
      mock.timers.tick(200);
      await device.settle();
    },
    changeQueue: async (change: () => void) => {
      change();
      for (const listener of listeners) listener();
      await device.settle();
    },
    goOnline: async () => {
      cloud.isOnline = true;
      online();
      await device.settle();
    },
    show: (id: string) => {
      const opened = loader.store.get().opened.get(id);
      const src = opened?.image?.src;
      return { ...opened, src: src?.startsWith('blob:') ? 'blob' : src };
    },
  };
}
const HASH = 'ab12cd34ef';
const image = (src: string) => ({ src }) as HTMLImageElement;
const pictures = { thumbnail: new Blob(['small']), preview: new Blob(['large']) };

let all: ReturnType<typeof setUp>;
beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
  all = setUp();
});

test('without a network, the files of a photo that was edited here are still known', async () => {
  const kept = { id: A, preview: 'v1', files: [], takenByCamera: true, edits: null };
  all.known.set(A, kept as unknown as Photo);
  all.cloud.isOnline = false;
  await all.look(A, B);
  assert.equal(all.show(A).photo?.id, A);
  assert.deepEqual(all.show(A).files, []);
  // The rest still waits for the cloud.
  assert.deepEqual([all.show(A).state, all.show(A).error?.code], ['failed', 'OFFLINE']);
  assert.equal(all.show(B).files, null);
  await all.goOnline();
  assert.deepEqual([all.show(A).state, all.show(A).src], ['done', `/api/photos/${A}/preview/v1`]);
});

test('the open photo comes first, and those that are far away are let go', async () => {
  await all.look(A, B, C);
  assert.deepEqual(
    all.images,
    [A, B, C].map((id) => `/api/photos/${id}/preview/v1`),
  );
  await all.look(D, C);
  assert.deepEqual([...all.loader.store.get().opened.keys()].toSorted(), [C, D]);
  // The one that stays is not loaded again.
  assert.equal(all.images.length, 4);
});

test('the photos next to the open one wait until it is there', async () => {
  let arrive = () => {};
  all.slow.set(A, new Promise((resolve) => (arrive = resolve)));
  await all.look(A, B, C);
  assert.deepEqual(all.images, [`/api/photos/${A}/preview/v1`]);
  arrive();
  await all.device.settle();
  assert.equal(all.images.length, 3);
});

test('a photo that someone has passed is cancelled', async () => {
  all.slow.set(A, new Promise(() => {}));
  await all.look(A);
  assert.equal(all.signals.get(A)?.aborted, false);
  await all.look(D);
  assert.equal(all.signals.get(A)?.aborted, true);
  assert.equal(all.show(D).state, 'done');
});

test('nothing is asked for photos that are passed quickly', async () => {
  await all.look(A);
  for (const id of [B, C, D]) {
    all.loader.want([id]);
    mock.timers.tick(30);
    await all.device.settle();
  }
  assert.equal(all.cloud.count(/api\/photos/), 1);
  mock.timers.tick(200);
  await all.device.settle();
  assert.equal(all.cloud.count(/api\/photos/), 2);
  assert.equal(all.show(D).state, 'done');
});

test('without the preview it says so, and tries again when someone asks', async () => {
  all.broken.add(/preview/);
  await all.look(A, B, C);
  for (const id of [A, B, C]) {
    assert.deepEqual([all.show(id).state, all.show(id).error?.code], ['failed', 'STORAGE_FAILED']);
  }
  all.broken.clear();
  all.loader.retry();
  // Whoever waits for it now must not take the last reason for the new one.
  assert.deepEqual([all.show(A).state, all.show(A).error], ['loading', null]);
  await all.device.settle();
  for (const id of [A, B, C]) {
    assert.deepEqual([all.show(id).state, all.show(id).error], ['done', null]);
    assert.match(all.show(id).src ?? '', /preview\/v1$/);
  }
});

test('someone asks again while the photos next to it are still failing', async () => {
  all.broken.add(/preview/);
  let fail = () => {};
  await all.look(A);
  all.slow.set(B, new Promise((resolve) => (fail = resolve)));
  await all.look(A, B, C);
  assert.deepEqual([all.show(A).state, all.show(B).state], ['failed', 'loading']);
  all.loader.retry();
  fail();
  all.broken.clear();
  await all.device.settle();
  for (const id of [A, B, C]) assert.match(all.show(id).src ?? '', /preview/);
});

test('when the network is back, nobody has to press anything', async () => {
  await all.look(A);
  all.cloud.isOnline = false;
  await all.look(B, A);
  assert.equal(all.show(B).error?.code, 'OFFLINE');
  assert.equal(all.show(B).src, undefined);
  // What is there already stays.
  assert.equal(all.show(A).state, 'done');
  await all.goOnline();
  assert.match(all.show(B).src ?? '', /preview/);
  assert.equal(all.show(B).error, null);
});

test('an open photo gets the preview that another device sends', async () => {
  all.previews.set(A, null);
  await all.look(A);
  assert.deepEqual(
    [all.show(A).state, all.show(A).src, all.show(A).error],
    ['done', undefined, null],
  );
  all.previews.set(A, 'v2');
  all.revisions.set(A, 1);
  all.library.set({});
  await all.device.settle();
  assert.equal(all.show(A).src, `/api/photos/${A}/preview/v2`);
});

test('a photo that is still uploading is shown from this device, also when it arrives', async () => {
  const { device, library, previews } = all;
  const file = device.add('IMG_1.jpg', 'photo');
  device.images.set(file.id, pictures);
  library.set({ list: library.get().list.with([row(file.id)]) });
  await all.look(file.id);
  assert.deepEqual([all.show(file.id).src, all.show(file.id).state], ['blob', 'done']);
  assert.deepEqual(
    all.show(file.id).files?.map(({ name, state }) => [name, state]),
    [['IMG_1.jpg', 'waiting']],
  );
  assert.equal(all.cloud.count(/GET/), 0);
  // It arrives while it is open.
  const before = all.show(file.id).image;
  previews.set(file.id, 'v1');
  await all.changeQueue(() =>
    device.change({ put: [{ ...file, photoId: file.id, stored: true }] }),
  );
  all.loader.retry();
  await device.settle();
  assert.equal(all.show(file.id).image, before);
  assert.equal(all.show(file.id).files?.[0]?.state, 'stored');
});

test('an edited photo is shown at once, and not loaded again when the cloud has it', async () => {
  await all.look(A);
  const look = { ...lookOf(1), isOriginal: false };
  const show = (looks: Map<string, ShownLook>, thumbnail: string) => {
    const row: PhotoRow = [A, EVENING, 1500, 0, thumbnail, 5];
    const list = (all.library.get().list ?? PhotoList.empty).with([row]);
    all.library.set({ list, looks });
    return all.device.settle();
  };
  await show(new Map([[A, look]]), nameOf(look.thumbnail));
  assert.deepEqual([all.show(A).src, all.show(A).state], ['blob', 'done']);
  all.previews.set(A, nameOf(look.preview));
  all.revisions.set(A, 1);
  await show(new Map(), nameOf(look.thumbnail));
  assert.equal(all.show(A).src, 'blob');
  assert.deepEqual(all.images, [`/api/photos/${A}/preview/v1`, 'blob']);
  // After a reset, there is the first one again.
  all.previews.set(A, 'v1');
  await show(new Map(), 'aabbccdd');
  assert.equal(all.show(A).src, `/api/photos/${A}/preview/v1`);
});

test('a photo that gets another id in the cloud stays open', async () => {
  const { device, library } = all;
  const file = device.add('PXL_1.dng', 'raw');
  device.images.set(file.id, pictures);
  library.set({ list: PhotoList.empty.with([row(A), row(file.id)]) });
  await all.look(file.id);
  const before = all.show(file.id).image;
  // The cloud says that it belongs to a photo that was there before.
  library.set({ list: PhotoList.empty.with([row(A)]) });
  await all.changeQueue(() => device.change({ put: [{ ...file, photoId: A }] }));
  assert.equal(all.open, A);
  assert.equal(all.show(A).image, before);
  assert.equal(all.loader.store.get().opened.has(file.id), false);
});

test('a photo of this device stays open, however long it takes to find it', async () => {
  const { device, status } = all;
  const file = device.add('scan.jpg', 'photo', { capturedAt: null });
  device.files.clear();
  await all.look(file.id);
  // The cloud does not know it, but this device may.
  assert.equal(all.show(file.id).state, 'loading');
  device.images.set(file.id, pictures);
  await all.changeQueue(() => device.change({ put: [file] }));
  status.set({ uploading: { photos: 1 } as ImportStatus['uploading'] });
  await device.settle();
  assert.deepEqual([all.show(file.id).src, all.show(file.id).state], ['blob', 'done']);
  assert.equal(all.show(file.id).hasFileTime, true);
});

test('a photo that nobody knows is gone, unless this device cannot say', async () => {
  const { status, device } = all;
  const unknown = '99999999-1111-4111-8111-111111111111';
  await all.look(unknown);
  status.set({ problem: 'DEVICE_STORAGE_FAILED' });
  await device.settle();
  assert.equal(all.show(unknown).state, 'failed');
  assert.equal(all.show(unknown).error?.code, 'DEVICE_STORAGE_FAILED');
  status.set({ uploading: { photos: 0 } as ImportStatus['uploading'] });
  all.loader.retry();
  await device.settle();
  assert.equal(all.show(unknown).state, 'gone');
});

test('the cloud can be asked again about a photo that is known', async () => {
  const all = setUp();
  await all.look(A);
  const asked = () => all.cloud.count(/^GET \/api\/photos/);
  const before = asked();
  all.loader.reload(A);
  assert.equal(all.loader.store.get().opened.get(A)?.state, 'loading');
  await all.device.settle();
  assert.equal(asked(), before + 1);
  assert.equal(all.loader.store.get().opened.get(A)?.state, 'done');
});

/** The library shows it differently from now on. */
function changeRow(looks = new Map<string, ShownLook>()): Promise<void> {
  all.revisions.set(A, (all.revisions.get(A) ?? 0) + 1);
  all.library.set({ looks });
  return all.device.settle();
}
/** The next images of a photo, or those of this device, wait for the answer. */
function hold(images: Map<string, Promise<void>>, id: string): () => Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  images.set(id, promise);
  return () => {
    images.delete(id);
    resolve();
    return all.device.settle();
  };
}

test('an image that is outdated does not cover the thumbnail until the next one is there', async () => {
  all.edited.add(A);
  await all.look(A);
  assert.match(all.show(A).src ?? '', /v1$/);
  // Another device has reset it.
  all.edited.delete(A);
  all.previews.set(A, 'v2');
  const arrive = hold(all.slow, A);
  await changeRow();
  assert.deepEqual([all.show(A).src, all.show(A).state], [undefined, 'loading']);
  await arrive();
  assert.match(all.show(A).src ?? '', /v2$/);
});

test('an image that arrives after a reset is not shown anymore', async () => {
  all.edited.add(A);
  const arrive = hold(all.slow, A);
  await all.look(A);
  all.edited.delete(A);
  all.previews.set(A, 'v2');
  await changeRow();
  const seen = new Set<string>();
  all.loader.store.subscribe(() => {
    const { src, state } = all.show(A);
    seen.add(`${state} ${src?.split('/').at(-1)}`);
  });
  await arrive();
  assert.deepEqual([...seen], ['loading undefined', 'done v2']);
});

test('the image of another step goes before the new one of this device is ready', async () => {
  await all.look(A);
  const arrive = hold(all.slow, 'blob');
  await changeRow(new Map([[A, { ...lookOf(1), isOriginal: false }]]));
  assert.equal(all.show(A).src, undefined);
  await arrive();
  assert.equal(all.show(A).src, 'blob');
});

test('after a reset, the image of this device stays until the same one of the cloud is there', async () => {
  all.edited.add(A);
  await all.look(A);
  await changeRow(new Map([[A, { ...lookOf(0), isOriginal: true }]]));
  assert.equal(all.show(A).src, 'blob');
  all.edited.delete(A);
  all.previews.set(A, 'v0');
  const arrive = hold(all.slow, A);
  await changeRow();
  assert.equal(all.show(A).src, 'blob');
  await arrive();
  assert.match(all.show(A).src ?? '', /v0$/);
});

test('a preview that takes long leaves a record of where the time went', async () => {
  await all.look(B);
  assert.deepEqual(all.records, []);
  all.edited.add(A);
  const arrive = hold(all.slow, A);
  const decode = hold(all.slowToDecode, A);
  await all.look(A);
  all.clock.goTo(SLOW_MS);
  await arrive();
  all.clock.goTo(SLOW_MS + 500);
  await decode();
  const [end, ...more] = all.records;
  assert.ok(end?.is === 'end');
  assert.deepEqual(more, []);
  assert.deepEqual([end.work, end.photo, end.result], ['preview', 'ab12cd34', 'done']);
  assert.deepEqual([end.downloadMs, end.decodeMs, end.slowest], [SLOW_MS, 500, 'download']);
});

test('a preview that does not load leaves a record, and one that nobody waits for only when it was slow', async () => {
  all.broken.add(/preview/);
  await all.look(A);
  const [end] = all.records;
  assert.ok(end?.is === 'end');
  assert.deepEqual([end.result, end.code], ['failed', 'STORAGE_FAILED']);
  all.records.length = 0;
  void hold(all.slow, B);
  await all.look(B);
  await all.look(C);
  assert.deepEqual(
    all.records.filter((record) => 'result' in record && record.result === 'cancelled'),
    [],
  );
});
