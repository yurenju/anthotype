// Albums go to the screen, the device and the cloud, also with gaps in between.
// What they share with marks is tested in outbox/outbox.test.ts.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { MAX_ALBUM_CHANGES } from '../../../shared/albums.ts';
import { cloud as login } from '../cloud/api.ts';
import type { QueuedFile } from '../import/queue.ts';
import { refusal } from '../import/testing/cloud.ts';
import { idOf, Machine, MarkedCloud, type MarkingTab, settle } from '../outbox/testing/devices.ts';
import { valuesFor } from './own.ts';

const SECOND = 1000;
const DAY = 24 * 3600 * SECOND;
const [TRIP, STREET] = ['trip', 'street'] as const;

let cloud: MarkedCloud;
let phone: Machine;
let computer: Machine;
beforeEach(() => {
  cloud = new MarkedCloud(5);
  phone = new Machine(cloud);
  computer = new Machine(cloud);
  Object.assign(globalThis, { window: globalThis, fetch: cloud.fetch });
  login.set({ state: 'logged-in', expired: false });
});

const create = (tab: MarkingTab, id: string, name: string, ...photos: number[]) =>
  tab.albumOutbox.set(
    new Map([valuesFor(id, { name }), ...photos.map((n) => [idOf(n), { [id]: true }] as const)]),
  );
const put = (tab: MarkingTab, id: string, isIn: boolean, ...photos: number[]) =>
  tab.albumOutbox.set(new Map(photos.map((number) => [idOf(number), { [id]: isIn }])));
/** What someone sees. */
const contents = ({ albums }: MarkingTab): Record<string, number[]> =>
  Object.fromEntries(
    [...albums.state.albums.values()].map(({ name, photos }) => [
      name,
      [...photos].map((id) => Number(id.slice(0, 8))).toSorted((a, b) => a - b),
    ]),
  );
const setCover = (tab: MarkingTab, id: string, photo: number | null) =>
  tab.albumOutbox.set(new Map([valuesFor(id, { cover: photo === null ? null : idOf(photo) })]));
/** The number of the photo that someone has chosen. */
const coverOf = ({ albums }: MarkingTab, id: string) => {
  const cover = albums.state.albums.get(id)?.cover;
  return cover ? Number(cover.slice(0, 8)) : null;
};
/** Every state that was on the screen, without repeats. */
function watch(tab: MarkingTab): string[] {
  const seen = [JSON.stringify(contents(tab))];
  tab.albums.store.subscribe(() => {
    const now = JSON.stringify(contents(tab));
    if (seen.at(-1) !== now) seen.push(now);
  });
  return seen;
}

test('a new album is on the screen at once, and then on every device', async () => {
  const tab = await phone.open();
  const seen = watch(tab);
  create(tab, TRIP, '花蓮', 1, 3);
  assert.deepEqual(contents(tab), { 花蓮: [1, 3] });
  await phone.pass(SECOND);
  assert.deepEqual(cloud.albumContents, { 花蓮: [1, 3] });
  assert.equal(tab.albumOutbox.countUnsent(), 0);
  // The list has it, so nothing has to stay, and nothing went back in between.
  assert.equal(phone.albumRecords.size, 0);
  assert.equal(seen.length, 2);

  const other = await computer.open();
  assert.deepEqual(contents(other), { 花蓮: [1, 3] });
  put(other, TRIP, false, 1);
  put(other, TRIP, true, 5);
  await computer.pass(SECOND);
  await tab.library.refreshAgain();
  assert.deepEqual(contents(tab), { 花蓮: [3, 5] });
});

test('without a network, it waits on the device, also after a reload', async () => {
  const before = await phone.open();
  cloud.isOnline = false;
  create(before, TRIP, '花蓮', 1, 2);
  put(before, TRIP, false, 2);
  await phone.pass(5 * SECOND);
  assert.equal(before.albumOutbox.countUnsent(), 3);

  const after = await phone.reload(before);
  assert.deepEqual(contents(after), { 花蓮: [1] });
  cloud.isOnline = true;
  after.comeBack();
  await phone.pass(SECOND);
  assert.deepEqual(cloud.albumContents, { 花蓮: [1] });
});

for (const [name, answer] of [
  ['the login has ended', () => refusal('LOGIN_REQUIRED', 401)],
  ['the free plan is used up', () => refusal('DATABASE_FAILED', 503)],
] as const) {
  test(`when ${name}, nothing is lost and it is sent later`, async () => {
    const tab = await phone.open();
    const stop = cloud.override(/^PATCH .*albums$/, answer);
    create(tab, TRIP, '花蓮', 1, 2);
    await phone.pass(DAY);
    assert.deepEqual(contents(tab), { 花蓮: [1, 2] });
    assert.equal(tab.albumOutbox.countUnsent(), 3);
    stop();
    login.set({ state: 'logged-in', expired: false });
    tab.comeBack();
    await phone.pass(DAY);
    assert.deepEqual(cloud.albumContents, { 花蓮: [1, 2] });
  });
}

test('more than fits into one request goes on where it stopped, the albums first', async () => {
  const amount = MAX_ALBUM_CHANGES;
  cloud = new MarkedCloud(amount);
  Object.assign(globalThis, { fetch: cloud.fetch });
  phone = new Machine(cloud);
  const tab = await phone.open();
  const all = Array.from({ length: amount }, (_, i) => i + 1);
  cloud.isOnline = false;
  // The device does not keep the order. So the albums may well be the last.
  put(tab, STREET, true, ...all);
  put(tab, TRIP, true, ...all);
  create(tab, STREET, '街頭');
  create(tab, TRIP, '花蓮');
  create(tab, 'empty', '台東');
  await settle();
  const again = await phone.reload(tab);
  cloud.isOnline = true;
  let answer = () => {};
  cloud.delay = new Promise((resolve) => (answer = resolve));
  again.comeBack();
  await settle();
  // The network goes away after the first request.
  cloud.isOnline = false;
  answer();
  await phone.pass(SECOND);
  const sizes = () =>
    cloud.albumUpdates.map(({ albums, photos }) => [albums.length, photos.length]);
  assert.deepEqual(sizes(), [[3, 997]]);
  const last = await phone.reload(again);
  cloud.isOnline = true;
  last.comeBack();
  await phone.pass(SECOND);
  // Only the rest, although one photo was cut in half.
  assert.deepEqual(sizes(), [
    [3, 997],
    [0, 1000],
    [0, 3],
  ]);
  const both = { 街頭: all, 花蓮: all, 台東: [] };
  assert.deepEqual(contents(last), both);
  assert.deepEqual(
    Object.values(cloud.albumContents).map((own) => own.length),
    [1000, 1000, 0],
  );
});

test('while nobody knows what is being imported, an album does not lose its photos', async () => {
  const tab = await phone.open();
  tab.setQueueRead(false);
  create(tab, TRIP, '花蓮', 1);
  await phone.pass(SECOND);
  assert.deepEqual(cloud.albumContents, { 花蓮: [1] });
  assert.equal(tab.albumOutbox.countUnsent(), 0);
});

test('a photo that is still being imported comes later, and follows to its new id', async () => {
  const [before, now] = [idOf(77), idOf(4)];
  const file = (photoId: string | null = null) =>
    ({ ...{ id: 'file', photo: before, photoId, joins: null } }) as QueuedFile;
  const tab = await phone.open([file()]);
  tab.setLocal(before);
  create(tab, TRIP, '花蓮', 77, 2);
  await phone.pass(SECOND);
  // The cloud has not heard of it, but the others do not wait.
  assert.deepEqual(cloud.albumContents, { 花蓮: [2] });
  assert.deepEqual(contents(tab), { 花蓮: [2, 77] });

  // The library had this photo already.
  tab.changeFiles(file(now));
  await phone.pass(SECOND);
  assert.deepEqual(cloud.albumContents, { 花蓮: [2, 4] });
  const again = await phone.reload(tab);
  assert.deepEqual(contents(again), { 花蓮: [2, 4] });
});

test('a cover is on the screen at once, and then on every device', async () => {
  const tab = await phone.open();
  create(tab, TRIP, '花蓮', 1, 3);
  assert.equal(coverOf(tab, TRIP), null);
  setCover(tab, TRIP, 1);
  assert.equal(coverOf(tab, TRIP), 1);
  await phone.pass(SECOND);
  assert.equal(cloud.albums.get(TRIP)?.cover, idOf(1));
  assert.equal(phone.albumRecords.size, 0);
  assert.equal(coverOf(tab, TRIP), 1);
  const other = await computer.open();
  assert.equal(coverOf(other, TRIP), 1);
  // Both change something else about it.
  setCover(other, TRIP, null);
  await computer.pass(SECOND);
  other.albumOutbox.set(new Map([valuesFor(TRIP, { name: '台東' })]));
  await computer.pass(SECOND);
  await tab.library.refreshAgain();
  assert.deepEqual([coverOf(tab, TRIP), contents(tab)], [null, { 台東: [1, 3] }]);
});

test('a device that has albums from before there were covers gets those that are chosen since', async () => {
  const tab = await phone.open();
  create(tab, TRIP, '花蓮', 1, 3);
  create(tab, STREET, '街頭', 2);
  await phone.pass(SECOND);
  const saved = phone.savedAlbums;
  assert.ok(saved);
  phone.savedAlbums = {
    ...saved,
    names: new Map([...saved.names].map(([id, [, name, deleted]]) => [id, [id, name, deleted]])),
  };
  const other = await computer.open();
  setCover(other, TRIP, 1);
  await computer.pass(SECOND);
  const again = await phone.reload(tab);
  assert.deepEqual([coverOf(again, TRIP), coverOf(again, STREET)], [1, null]);
});

test('a cover that is still being imported comes later, and follows to its new id', async () => {
  const [before, now] = [idOf(77), idOf(4)];
  const file = (photoId: string | null = null) =>
    ({ ...{ id: 'file', photo: before, photoId, joins: null } }) as QueuedFile;
  const tab = await phone.open([file()]);
  tab.setLocal(before);
  create(tab, TRIP, '花蓮', 77, 2);
  setCover(tab, TRIP, 77);
  await phone.pass(SECOND);
  // The album does not wait for it.
  assert.deepEqual(cloud.albumContents, { 花蓮: [2] });
  assert.equal(cloud.albums.get(TRIP)?.cover, null);
  assert.equal(coverOf(tab, TRIP), 77);
  assert.equal(tab.albumOutbox.countUnsent(), 2);

  tab.changeFiles(file(now));
  assert.equal(coverOf(tab, TRIP), 4);
  await phone.pass(SECOND);
  assert.equal(cloud.albums.get(TRIP)?.cover, now);
  assert.equal(tab.albumOutbox.countUnsent(), 0);
  // Taking something back may still say what it was called before.
  setCover(tab, TRIP, 2);
  setCover(tab, TRIP, 77);
  await phone.pass(SECOND);
  assert.equal(cloud.albums.get(TRIP)?.cover, now);
  assert.equal(coverOf(await phone.reload(tab), TRIP), 4);
});

test('a cover that an older tab has sent too early is sent again', async () => {
  const [before, now] = [idOf(77), idOf(4)];
  const file = (photoId: string | null = null) =>
    ({ ...{ id: 'file', photo: before, photoId, joins: null } }) as QueuedFile;
  const first = await phone.open();
  create(first, TRIP, '花蓮', 2);
  await phone.pass(SECOND);
  const tab = await phone.open([file()]);
  setCover(tab, TRIP, 77);
  await settle();
  // It knows nothing of covers, and sends whatever it finds.
  const [[key, { cover }] = assert.fail()] = phone.albumRecords;
  assert.ok(cover);
  tab.albumOutbox.taken(
    [{ id: key, fields: { cover: before }, writes: { cover: cover.write } }],
    { library: cloud.libraryId, change: cloud.change + 1, time: 0 },
    () => false,
  );
  tab.changeFiles(file(now));
  await phone.pass(SECOND);
  assert.equal(cloud.albums.get(TRIP)?.cover, now);
});

test('while nobody knows what is being imported, only a cover that is listed is sent', async () => {
  const tab = await phone.open();
  tab.setQueueRead(false);
  create(tab, TRIP, '花蓮', 1);
  create(tab, STREET, '街頭', 2);
  setCover(tab, TRIP, 1);
  setCover(tab, STREET, 99);
  await phone.pass(SECOND);
  assert.deepEqual(
    [TRIP, STREET].map((id) => cloud.albums.get(id)),
    [
      { name: '花蓮', deleted: false, cover: idOf(1), change: cloud.albums.get(TRIP)?.change },
      { name: '街頭', deleted: false, cover: null, change: cloud.albums.get(STREET)?.change },
    ],
  );
  assert.equal(tab.albumOutbox.countUnsent(), 1);
});

test('two devices change one album, and both see the same in the end', async () => {
  const tab = await phone.open();
  create(tab, TRIP, '花蓮', 1, 2);
  await phone.pass(SECOND);
  const other = await computer.open();
  cloud.isOnline = false;
  put(tab, TRIP, false, 1);
  put(tab, TRIP, true, 3);
  await phone.pass(SECOND);
  cloud.isOnline = true;
  // This one deletes it, and hears nothing of the photos.
  put(other, TRIP, true, 4);
  other.albumOutbox.set(new Map([valuesFor(TRIP, { deleted: true })]));
  await computer.pass(SECOND);
  tab.comeBack();
  await phone.pass(SECOND);
  await other.library.refreshAgain();
  assert.deepEqual([contents(tab), contents(other)], [{}, {}]);
  // Whoever takes the deletion back sees what both have done.
  other.albumOutbox.set(new Map([valuesFor(TRIP, { deleted: false })]));
  await computer.pass(SECOND);
  await tab.library.refreshAgain();
  assert.deepEqual([contents(tab), contents(other)], [{ 花蓮: [2, 3, 4] }, { 花蓮: [2, 3, 4] }]);
});

test('another change that arrives first does not bring the old album back', async () => {
  const tab = await phone.open();
  create(tab, TRIP, '花蓮', 1);
  await phone.pass(SECOND);
  const seen = watch(tab);
  let answer = () => {};
  cloud.delay = new Promise((resolve) => (answer = resolve));
  put(tab, TRIP, false, 1);
  await phone.pass(SECOND);
  // Someone else has changed something meanwhile, and this tab hears of it first.
  cloud.addPhoto(idOf(9));
  await tab.library.refreshAgain();
  answer();
  await phone.pass(SECOND);
  assert.deepEqual(seen, ['{"花蓮":[1]}', '{"花蓮":[]}']);
});

test('an album of a photo that was deleted for good goes without it', async () => {
  const tab = await phone.open();
  cloud.isOnline = false;
  create(tab, TRIP, '花蓮', 1, 2);
  await settle();
  cloud.erase(idOf(1));
  cloud.isOnline = true;
  tab.comeBack();
  await phone.pass(SECOND);
  assert.deepEqual(cloud.albumContents, { 花蓮: [2] });
  assert.equal(tab.albumOutbox.countUnsent(), 0);
});

test('after another database was put back, the albums come from there', async () => {
  const tab = await phone.open();
  create(tab, TRIP, '花蓮', 1);
  await phone.pass(SECOND);
  cloud.libraryId = 'another';
  cloud.albums.clear();
  cloud.albumPhotos.clear();
  await tab.library.refreshAgain();
  assert.deepEqual(contents(tab), {});
  assert.deepEqual(contents(await phone.reload(tab)), {});
});

test('a logout leaves nothing on the screen, and what still runs does not bring it back', async () => {
  const tab = await phone.open();
  create(tab, TRIP, '花蓮', 1);
  await phone.pass(SECOND);
  let answer: (response: Response) => void = () => {};
  const stop = cloud.override(
    /albums\/changes/,
    () => new Promise((resolve) => (answer = resolve)),
  );
  cloud.addPhoto(idOf(9));
  void tab.library.refreshAgain();
  await settle();
  await tab.library.clear();
  assert.equal(tab.albums.state.albums.size, 0);
  answer(
    Response.json({
      ...{ library: cloud.libraryId, change: cloud.change, more: false, photos: [] },
      albums: [[TRIP, '花蓮', 0]],
    }),
  );
  stop();
  await settle();
  assert.equal(tab.albums.state.albums.size, 0);
});

test('without the answer about albums, the photos are there and it tries again', async () => {
  const stop = cloud.override(/albums\/changes/, () => refusal('DATABASE_FAILED', 503));
  const tab = await phone.open();
  assert.equal(tab.library.state.list?.length, 5);
  assert.equal(tab.library.state.error?.code, 'DATABASE_FAILED');
  assert.equal(tab.albums.state.isComplete, false);
  stop();
  await tab.library.refreshAgain();
  assert.equal(tab.library.state.error, null);
  assert.equal(tab.albums.state.isComplete, true);
});
