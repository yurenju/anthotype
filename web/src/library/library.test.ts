// How the page gets to know the photos, also with gaps. The Worker is made up
// here; what the real one answers is tested in worker/tests.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { Changes, FirstBatch, PhotoRow } from '../../../shared/library.ts';
import { ok } from '../../../shared/result.ts';
import { cloud as login } from '../cloud/api.ts';
import { lookOf } from '../device/testing/device.ts';
import { FakeCloud, refusal } from '../import/testing/cloud.ts';
import { EVENING, MINUTE } from '../import/testing/device.ts';
import { nameOf } from '../sync/look.ts';
import type { SavedLibrary } from './cache.ts';
import { Library, type LocalPhoto } from './library.ts';

const BATCH = 3;
/** The flag of a photo that is not backed up. */
const WAITING = 1;
/** The flag of a photo that someone wants to keep. */
const KEPT = 8;
const idOf = (number: number) => `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
const row = (number: number, waiting = false): PhotoRow => [
  ...([idOf(number), EVENING + number * MINUTE, 1500, 0, 'aabbccdd'] as const),
  waiting ? WAITING : 0,
];

let cloud: FakeCloud;
/** What the cloud has, the newest first. */
let photos: PhotoRow[];
let changes: Changes;
let libraryId: string;
/** What the device keeps. */
let kept: SavedLibrary | null;
let back = () => {};
let online = () => {};

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
  cloud = new FakeCloud();
  Object.assign(globalThis, { window: globalThis, fetch: cloud.fetch });
  login.set({ state: 'logged-in', expired: false });
  photos = [5, 4, 3, 2, 1].map((number) => row(number));
  libraryId = 'first';
  changes = { photos: [], change: 5, more: false } as unknown as Changes;
  kept = null;
  const batch = (start: number) => {
    const end = start + BATCH;
    const next = end < photos.length ? String(end) : null;
    return { library: libraryId, photos: photos.slice(start, end), next };
  };
  cloud.override(/photos\?before=/, () =>
    Response.json(batch(Number(cloud.requests.at(-1)?.split('=')[1]))),
  );
  cloud.override(/photos\/changes/, () =>
    cloud.requests.at(-1)?.endsWith(`library=${libraryId}`)
      ? Response.json(changes)
      : refusal('LIST_OUTDATED', 409),
  );
  // Nothing is in it. See trash.test.ts for the other cases.
  cloud.override(/trash/, () =>
    Response.json({ library: libraryId, change: changes.change, photos: [], next: null }),
  );
  cloud.override(/photos$/, () => {
    const first: FirstBatch = { ...batch(0), change: 5, months: [[202612, photos.length]] };
    return Response.json(first);
  });
});

function visit(): Library {
  const library = new Library({
    tryRead: async () => ok(kept),
    trySave: async (saved) => {
      kept = saved;
      return ok(true);
    },
    tryRemove: async () => {
      kept = null;
      return ok(null);
    },
    isKept: () => kept !== null,
    setKept: () => {},
    onReturn: (work) => (back = work),
    onOnline: (work) => (online = work),
    now: () => 1000,
    after: () => () => {},
  });
  library.firstScreenShown();
  return library;
}
async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 20; quiet++) {
    const before = cloud.activity;
    await new Promise(setImmediate);
    if (cloud.activity !== before) quiet = 0;
  }
}
const idsOf = ({ state: { list } }: Library) =>
  Array.from({ length: list?.length ?? 0 }, (_, index) => Number(list?.id(index).slice(0, 8)));

const local = (number: number, change: Partial<LocalPhoto> = {}): LocalPhoto => ({
  ...{ id: idOf(number), takenAt: EVENING + number * MINUTE, ratio: 1.5, color: 0 },
  ...{ name: 'IMG_1.DNG', displayable: true, thumbnail: null, state: 'waiting' },
  ...change,
});

test('a second visit goes on where the first list was interrupted', async () => {
  const first = visit();
  // The network goes away after the first batch.
  const { store } = first;
  const stop = store.subscribe(() => {
    if (store.get().list) cloud.isOnline = false;
  });
  await first.start();
  stop();
  assert.deepEqual(idsOf(first), [5, 4, 3]);
  assert.deepEqual([first.state.error?.code, first.state.confirmed], ['OFFLINE', false]);
  assert.deepEqual(first.state.missing, [[202612, 2]]);
  assert.equal(first.state.isComplete, false);

  cloud.isOnline = true;
  cloud.requests.length = 0;
  const second = visit();
  await second.start();
  assert.deepEqual(idsOf(second), [5, 4, 3, 2, 1]);
  assert.deepEqual([second.state.missing, second.state.confirmed], [[], true]);
  assert.equal(second.state.isComplete, true);
  assert.equal(cloud.count(/photos$/), 0);
});

test('a database that was put back makes the list start over', async () => {
  const library = visit();
  await library.start();
  assert.equal(library.state.list?.length, 5);
  libraryId = 'another';
  photos = [row(2), row(1)];
  back();
  // What is on the screen stays until the new list is there.
  assert.equal(library.state.list?.length, 5);
  await settle();
  assert.deepEqual(idsOf(library), [2, 1]);
  const next = visit();
  await next.start();
  assert.deepEqual(idsOf(next), [2, 1]);
});

test('coming back fetches only the changes', async () => {
  const library = visit();
  await library.start();
  cloud.requests.length = 0;
  changes = {
    ...{ change: 8, more: false },
    photos: [[idOf(5)], row(6), row(3, true)],
  } as unknown as Changes;
  back();
  assert.equal(library.state.confirmed, false);
  await settle();
  assert.deepEqual(idsOf(library), [6, 4, 3, 2, 1]);
  // A photo that is gone may be in the trash.
  assert.deepEqual([cloud.requests.length, cloud.count(/changes/)], [2, 2]);
  assert.equal(library.state.confirmed, true);
  assert.equal(library.revisionOf(idOf(3)), 1);
});

test('a request that was lost just before the network came back is sent again', async () => {
  const library = visit();
  await library.start();
  let lose = () => {};
  const lost = new Promise<void>((resolve) => (lose = resolve));
  const before = cloud.count(/changes/);
  cloud.override(
    /changes/,
    async () => {
      await lost;
      throw new TypeError('Failed to fetch');
    },
    1,
  );
  back();
  await settle();
  online();
  lose();
  await settle();
  assert.equal(cloud.count(/changes/), before + 2);
  assert.deepEqual([library.state.error, library.state.confirmed], [null, true]);
});

test('photos of this device are between the others', async () => {
  const library = visit();
  await library.start();
  const thumbnail = new Blob(['small']);
  library.setLocal([local(3, { state: 'failed' }), local(2.5, { id: idOf(9), thumbnail })]);
  assert.deepEqual(idsOf(library), [5, 4, 3, 9, 2, 1]);
  const { list } = library.state;
  assert.deepEqual(
    [2, 3, 4].map((index) => list?.at(index).backedUp),
    [false, false, true],
  );
  assert.match(
    library.thumbnailOf({ id: idOf(9), thumbnail: null, edited: false }) ?? '',
    /^blob:/,
  );
  library.setLocal([]);
  assert.deepEqual(idsOf(library), [5, 4, 3, 2, 1]);
});

/** The server has the photo with these edits. */
const editedRow = (number: number, exposure: number): PhotoRow => [
  ...([idOf(number), EVENING + number * MINUTE, 1500, 0] as const),
  ...([nameOf(lookOf(exposure).thumbnail), 4] as const),
];
async function change(...rows: PhotoRow[]): Promise<void> {
  changes = { photos: rows, change: changes.change + 1, more: false } as unknown as Changes;
  back();
  await settle();
}
const thumbnailOf = (library: Library, number: number) => {
  const { list } = library.state;
  const photo = list?.at(list.indexOf(idOf(number)));
  return photo ? library.thumbnailOf(photo) : null;
};
const pathOf = (number: number, name: string) => `/api/photos/${idOf(number)}/thumbnail/${name}`;

test('an edited photo looks like that at once, and then the way the server says', async () => {
  const library = visit();
  await library.start();
  await settle();
  const look = { ...lookOf(1), ratio: 0.8, color: 0x112233, isOriginal: false };
  library.showLook(idOf(2), look);
  assert.match(thumbnailOf(library, 2) ?? '', /^blob:/);
  const { list } = library.state;
  const photo = list?.at(list.indexOf(idOf(2)));
  assert.deepEqual([photo?.ratio, photo?.color, photo?.backedUp], [0.8, 0x112233, true]);
  assert.deepEqual(idsOf(library), [5, 4, 3, 2, 1]);

  // Changes of other photos do not bring the old one back, nor does its own row.
  await change(row(1), row(2));
  assert.match(thumbnailOf(library, 2) ?? '', /^blob:/);
  await change(editedRow(2, 1));
  assert.equal(thumbnailOf(library, 2), pathOf(2, nameOf(look.thumbnail)));
  assert.equal(library.state.looks.size, 0);
});

test('a picture that arrives late does not replace a newer one of this tab', async () => {
  const library = visit();
  await library.start();
  await settle();
  library.showLook(idOf(2), { ...lookOf(1), isOriginal: false });
  library.showLook(idOf(2), { ...lookOf(2), isOriginal: false });
  await change(editedRow(2, 1));
  assert.deepEqual(library.state.looks.get(idOf(2)), { ...lookOf(2), isOriginal: false });
  // Another device has edited it since.
  await change(editedRow(2, 3));
  assert.equal(thumbnailOf(library, 2), pathOf(2, nameOf(lookOf(3).thumbnail)));
});

test('the look of another file is shown from the cloud, until the list has it', async () => {
  const library = visit();
  await library.start();
  await settle();
  await change(editedRow(2, 1));
  const other = { thumbnail: 'bbbbbbbb', preview: 'cccccccc', ratio: 0.5, color: 1 };
  library.showLook(idOf(2), other);
  assert.equal(thumbnailOf(library, 2), pathOf(2, 'bbbbbbbb'));
  const list = library.state.list as NonNullable<typeof library.state.list>;
  assert.equal(list.at(list.indexOf(idOf(2))).ratio, 0.5);
  const [id, takenAt] = row(2);
  await change([id, takenAt, 500, 1, 'bbbbbbbb', 5]);
  assert.equal(library.state.looks.size, 0);
  assert.equal(thumbnailOf(library, 2), pathOf(2, 'bbbbbbbb'));
});

test('an edited photo that the list does not have yet stays the way it is here', async () => {
  const library = visit();
  library.showLook(idOf(2), { ...lookOf(2), isOriginal: false });
  photos = photos.map((photo) => (photo[0] === idOf(2) ? editedRow(2, 1) : photo));
  await library.start();
  await settle();
  assert.match(thumbnailOf(library, 2) ?? '', /^blob:/);
  await change(editedRow(2, 2));
  assert.equal(library.state.looks.size, 0);
  library.showLook(idOf(2), { ...lookOf(3), isOriginal: false });
  library.showLook(idOf(2), null);
  assert.equal(thumbnailOf(library, 2), pathOf(2, nameOf(lookOf(2).thumbnail)));
});

test('without its edits, a photo has its first thumbnail again', async () => {
  const library = visit();
  await library.start();
  await settle();
  library.showLook(idOf(2), { ...lookOf(1), isOriginal: false });
  library.showLook(idOf(2), { ...lookOf(0), isOriginal: true });
  assert.equal(thumbnailOf(library, 2), pathOf(2, 'aabbccdd'));
  // The server has to say it when it shows the edits.
  await change(editedRow(2, 1));
  library.showLook(idOf(2), { ...lookOf(0), isOriginal: true });
  assert.match(thumbnailOf(library, 2) ?? '', /^blob:/);
  await change(row(2));
  assert.equal(thumbnailOf(library, 2), pathOf(2, 'aabbccdd'));
});

test('photos that wait on another device count, whatever waits here', async () => {
  photos = [row(5), row(4, true), row(3, true), row(2), row(1)];
  const library = visit();
  await library.start();
  assert.equal(library.state.waitingElsewhere, 2);
  // This device looks after one of them, and one is in the cloud already.
  library.setLocal([local(4), local(5)]);
  assert.equal(library.state.waitingElsewhere, 1);
});

test('after a logout in another tab, nothing is left', async () => {
  const library = visit();
  await library.start();
  kept = null;
  back();
  assert.deepEqual([library.state.list, login.get().state], [null, 'login']);
});

test('when the first list cannot be loaded it says so, and trying again helps', async () => {
  cloud.isOnline = false;
  const library = visit();
  await library.start();
  assert.deepEqual([library.state.error?.code, library.state.list], ['OFFLINE', null]);
  cloud.isOnline = true;
  await library.refresh();
  assert.equal(library.state.error, null);
  assert.deepEqual(idsOf(library), [5, 4, 3, 2, 1]);
});

test('a list from before the marks is downloaded once more, and shown until then', async () => {
  await visit().start();
  cloud.requests.length = 0;
  // What an older page has saved, and what has been marked since then.
  delete kept?.list.marks;
  photos = [row(5), row(4), row(3), row(2), [...row(1).slice(0, 5), KEPT] as unknown as PhotoRow];

  cloud.isOnline = false;
  const offline = visit();
  await offline.start();
  assert.deepEqual(idsOf(offline), [5, 4, 3, 2, 1]);
  // Nobody can say how many photos have which marks.
  assert.equal(offline.state.isComplete, false);

  cloud.isOnline = true;
  const library = visit();
  await library.start();
  assert.equal(library.state.list?.at(4).flag, 1);
  assert.equal(cloud.count(/photos$/), 1);
  await visit().start();
  assert.equal(cloud.count(/photos$/), 1);
});

test('own marks lie over the list until it has them', async () => {
  const library = visit();
  // Sent, and the cloud has said that it was the change with this number.
  const own = { at: 6 };
  library.layOver((at) =>
    at && at.change < own.at ? new Map([[idOf(4), { stars: 3 as const }]]) : new Map(),
  );
  const seen: number[] = [];
  library.store.subscribe(() => seen.push(library.state.list?.at(1).stars ?? 0));
  await library.start();
  const at = { library: 'first', change: 5, time: 1000 };
  assert.deepEqual([library.shownAt, library.savedAt], [at, at]);

  // An edited photo keeps its marks, although the page makes up its row.
  library.showLook(idOf(4), { ...lookOf(1), isOriginal: false });
  // Another device was later than this one, so its value comes with the same answer.
  changes = {
    ...{ library: 'first', change: 7, more: false },
    photos: [[...row(4).slice(0, 5), 5 * 32] as unknown as PhotoRow],
  } as Changes;
  await library.refreshAgain();
  assert.deepEqual([...new Set(seen)], [3, 5]);
  assert.equal(library.savedAt?.change, 7);
});
