// Which image an open photo gets, from which place, and what is left of it when
// something changes meanwhile.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import type { Photo, PhotoFile, PhotoRow } from '../../../shared/library.ts';
import { tryApi } from '../cloud/api.ts';
import { lookOf } from '../device/testing/device.ts';
import { createBegin } from '../diagnostics/operation.ts';
import { type ImportStatus, imports } from '../import/status.ts';
import { refusal } from '../import/testing/cloud.ts';
import { Device, EVENING } from '../import/testing/device.ts';
import { Store } from '../store.ts';
import { nameOf, type OwnLook } from '../sync/look.ts';
import { FakeClock } from '../testing/clock.ts';
import { usualFile } from './file-pictures.ts';
import { PhotoList } from './photo-list.ts';
import { type Opened, Previews, SLOW_MS } from './preview-loader.ts';

const ids = [1, 2, 3, 4].map((digit) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`);
const [A, B, C, D] = ids as [string, string, string, string];
const THUMBNAIL = 'aaaaaaaa';
const row = (id: string): PhotoRow => [id, EVENING, 1500, 0, THUMBNAIL, 1];

function setUp() {
  const device = new Device();
  const { cloud } = device;
  const previews = new Map<string, string | null>(ids.map((id) => [id, 'v1']));
  const revisions = new Map<string, number>();
  const library = new Store({
    list: PhotoList.empty.with(ids.map(row)),
    trash: PhotoList.empty,
    local: new Map(),
    looks: new Map<string, OwnLook>(),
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
  const thumbnails = new Map<string, string>();
  /** What the cloud says about the files of a photo. */
  const files = new Map<string, Partial<PhotoFile>[]>();
  /** The addresses of images that cannot be loaded. */
  const broken = new Set<RegExp>();
  cloud.override(/GET \/api\/photos/, () => {
    const id = cloud.requests.at(-1)?.split('/').at(-1) ?? '';
    const preview = previews.get(id);
    if (preview === undefined) return refusal('NOT_FOUND', 404);
    const edits = edited.has(id) ? { file: HASH, isShown: true } : null;
    const thumbnail = thumbnails.get(id) ?? THUMBNAIL;
    const rest = { edits, files: files.get(id) ?? [] };
    const photo = { id, thumbnail, preview, ratio: 1.5, takenByCamera: true, ...rest };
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
    address: {
      get: () => ({
        photo: open,
        panel: null,
        isSelecting: false,
        isInTrash: false,
        isInAlbums: false,
        album: null,
        addingTo: null,
      }),
    },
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
      const { isOnline } = cloud;
      await slow.get(id);
      if (!isBroken) onDownload?.();
      await slowToDecode.get(id);
      return isBroken || signal.aborted || !isOnline ? null : image(url);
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
      thumbnails,
      files,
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

test('what someone says about the open photo loads nothing again', async () => {
  await all.look(A);
  all.cloud.isOnline = false;
  const requests = all.cloud.requests.length;
  const { list } = all.library.get();
  all.library.set({ list: list.withFields(new Map([[A, { flag: 1, stars: 4 }]])) });
  assert.equal(all.show(A).state, 'done');
  await all.device.settle();
  assert.deepEqual([all.show(A).state, all.cloud.requests.length], ['done', requests]);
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
  all.files.set(file.id, [{ hash: file.hash, preview: 'v1' }]);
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
  const show = (looks: Map<string, OwnLook>, thumbnail: string) => {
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
  await all.changeQueue(() =>
    device.change({ put: [{ ...file, photoId: A, imagesToSend: ['preview'] }] }),
  );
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

/** The cloud shows it differently from now on, and the list has heard of it. */
function showInCloud(preview: string, isEdited: boolean) {
  const thumbnail = isEdited ? 'eeeeeeee' : THUMBNAIL;
  all.previews.set(A, preview);
  all.thumbnails.set(A, thumbnail);
  if (isEdited) all.edited.add(A);
  else all.edited.delete(A);
  return changeList([A, EVENING, 1500, 0, thumbnail, isEdited ? 5 : 1]);
}
function changeList(row: PhotoRow, looks = new Map<string, OwnLook>()): Promise<void> {
  all.revisions.set(A, (all.revisions.get(A) ?? 0) + 1);
  all.library.set({ list: all.library.get().list.with([row]), looks });
  return all.device.settle();
}
function showLook(look: OwnLook): Promise<void> {
  const row: PhotoRow = [A, EVENING, 1500, 0, nameOf(look.thumbnail), 5];
  return changeList(row, new Map([[A, look]]));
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
/** What someone sees from now on, without repetitions. */
function watch(): string[] {
  const seen: string[] = [];
  all.loader.store.subscribe(() => {
    const { src, state } = all.show(A);
    const now = `${state} ${src?.split('/').at(-1)}`;
    if (seen.at(-1) !== now) seen.push(now);
  });
  return seen;
}

test('an image that is outdated does not cover the thumbnail until the next one is there', async () => {
  await showInCloud('v1', true);
  await all.look(A);
  assert.match(all.show(A).src ?? '', /v1$/);
  const seen = watch();
  const arrive = hold(all.slow, A);
  await showInCloud('v2', false);
  await arrive();
  assert.deepEqual(seen, ['loading undefined', 'done v2']);
});

test('an outdated image also goes when the cloud does not answer', async () => {
  await showInCloud('v1', true);
  await all.look(A);
  all.cloud.isOnline = false;
  await changeList(row(A));
  assert.deepEqual([all.show(A).src, all.show(A).state], [undefined, 'failed']);
});

test('an image that arrives after a reset is not shown anymore', async () => {
  await showInCloud('v1', true);
  const arrive = hold(all.slow, A);
  await all.look(A);
  await showInCloud('v2', false);
  const seen = watch();
  await arrive();
  assert.deepEqual(seen, ['loading undefined', 'done v2']);
});

test('an image that has arrived counts when only something else has changed', async () => {
  const arrive = hold(all.slow, A);
  await all.look(A);
  // Such as the network that was back for a moment.
  all.loader.retry();
  all.cloud.isOnline = false;
  await arrive();
  assert.match(all.show(A).src ?? '', /v1$/);
});

test('the image of another step goes before the new one of this device is ready', async () => {
  await all.look(A);
  const arrive = hold(all.slow, 'blob');
  await showLook({ ...lookOf(1), isOriginal: false });
  assert.equal(all.show(A).src, undefined);
  await arrive();
  assert.equal(all.show(A).src, 'blob');
});

test('edits that are reset before the cloud has heard of them are gone at once', async () => {
  await all.look(A);
  await showLook({ ...lookOf(1), isOriginal: false });
  assert.equal(all.show(A).src, 'blob');
  const seen = watch();
  await changeList(row(A));
  assert.deepEqual(seen, ['loading undefined', 'done v1']);
});

test('after a reset, the image of this device stays until the same one of the cloud is there', async () => {
  await showInCloud('v1', true);
  await all.look(A);
  await showLook({ ...lookOf(0), isOriginal: true });
  const seen = watch();
  await showInCloud('v0', false);
  assert.deepEqual(seen, ['loading blob', 'done v0']);
});

test('a preview that takes long leaves a record of where the time went', async () => {
  await all.look(B);
  assert.equal(all.records.length, 0);
  await showInCloud('v1', true);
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

test('a preview that does not load leaves a record for each try', async () => {
  all.broken.add(/preview/);
  await all.look(A);
  const ends = all.records.map((end) => (end.is === 'end' ? [end.code, end.attempt] : null));
  assert.deepEqual(ends, [
    ['STORAGE_FAILED', 1],
    ['STORAGE_FAILED', 2],
  ]);
});

test('a preview that nobody waits for anymore leaves a record when it was slow', async () => {
  for (const [ms, count] of [
    [SLOW_MS - 1, 0],
    [SLOW_MS, 1],
  ] as const) {
    const arrive = hold(all.slow, A);
    await all.look(A);
    all.clock.goTo(all.clock.now() + ms);
    await all.look(D);
    await arrive();
    assert.equal(all.records.length, count);
  }
  const [end] = all.records;
  assert.ok(end?.is === 'end');
  assert.equal(end.result, 'cancelled');
});

test('after a reset, the preview of the other edited file comes from the cloud', async () => {
  await showLook({ ...lookOf(1), isOriginal: false });
  await all.look(A);
  assert.equal(all.show(A).src, 'blob');
  const seen = watch();
  const other = { thumbnail: 'bbbbbbbb', preview: 'v2', ratio: 1.5, color: 0 };
  // The answer of the cloud is still about the other steps.
  await showLook(other);
  assert.match(all.show(A).src ?? '', /v2$/);
  assert.equal(
    seen.some((now) => /v1/.test(now)),
    false,
  );
});

/** A photo of the cloud with one file, and another one that is imported now. */
async function addTo(photo: string, theirs: string, mine: string, preview: string | null) {
  const { device, files } = all;
  const kind = theirs.endsWith('.jpg') ? 'jpeg' : 'raw';
  files.set(photo, [
    { hash: theirs, name: theirs, kind, stored: true, displayable: true, preview },
  ]);
  const file = device.add(mine, mine, { joins: photo });
  device.images.set(file.id, pictures);
  await all.look(photo);
  const usual = () => {
    const { files, photo: known, coming } = all.show(photo) as unknown as Opened;
    return usualFile({ files: files ?? [], photo: known, coming });
  };
  return { file, usual };
}

test('a RAW on its way does not take the place of the JPG that the library shows', async () => {
  for (const [id, preview] of [
    [A, 'v1'],
    // From a version that did not say whose preview it is.
    [B, null],
  ] as const) {
    const { file, usual } = await addTo(id, 'theirs.jpg', `${id}.dng`, preview);
    const src = `/api/photos/${id}/preview/v1`;
    assert.deepEqual([all.show(id).src, usual()], [src, 'theirs.jpg']);
    // The cloud has taken it, and does not want its picture.
    all.files.get(id)?.push({ hash: file.hash, kind: 'raw', stored: false, displayable: true });
    await all.changeQueue(() =>
      all.device.change({
        put: [{ ...file, joins: null, photoId: id }],
        images: [[file.id, null]],
      }),
    );
    all.loader.retry();
    await all.device.settle();
    assert.deepEqual([all.show(id).src, usual()], [src, 'theirs.jpg']);
  }
  assert.equal(all.images.includes('blob'), false);
});

test('a JPG on its way takes the place of the RAW that the library shows, and stays', async () => {
  const { file, usual } = await addTo(A, 'theirs.dng', 'mine.jpg', 'v1');
  assert.deepEqual([all.show(A).src, usual()], ['blob', file.hash]);
  const before = all.show(A).image;
  all.files.get(A)?.push({ hash: file.hash, kind: 'jpeg', stored: true, preview: 'v2' });
  all.previews.set(A, 'v2');
  await all.changeQueue(() =>
    all.device.change({ put: [{ ...file, joins: null, photoId: A, stored: true }] }),
  );
  await changeList(row(A));
  assert.equal(all.show(A).image, before);
  assert.equal(usual(), file.hash);
});
