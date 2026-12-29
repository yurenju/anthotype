// Marks go to the screen, the device and the cloud, also with gaps in between.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { MAX_PHOTOS_PER_UPDATE } from '../../../shared/library.ts';
import { cloud as login } from '../cloud/api.ts';
import type { QueuedFile } from '../import/queue.ts';
import { refusal } from '../import/testing/cloud.ts';
import { idOf, Machine, MarkedCloud, type MarkingTab, settle } from './testing/devices.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let cloud: MarkedCloud;
let phone: Machine;
beforeEach(() => {
  cloud = new MarkedCloud(5);
  phone = new Machine(cloud);
  Object.assign(globalThis, { window: globalThis, fetch: cloud.fetch });
  login.set({ state: 'logged-in', expired: false });
});

test('a mark is on the screen at once, and then on the device and in the cloud', async () => {
  const tab = await phone.open();
  tab.mark({ flag: 1 }, 2);
  assert.deepEqual(tab.marksOf(2), [1, 0]);
  assert.equal(tab.isHeld, true);
  await settle();
  assert.equal(tab.isHeld, false);
  assert.equal(phone.records.size, 1);
  assert.equal(tab.outbox.countUnsent(), 1);
  assert.deepEqual(
    [tab.outbox.hasUnsent([idOf(1), idOf(2)]), tab.outbox.hasUnsent([idOf(1)])],
    [true, false],
  );

  await phone.pass(SECOND);
  assert.equal(tab.outbox.hasUnsent([idOf(2)]), false);
  assert.deepEqual(cloud.marksOf(2), [1, 0]);
  assert.deepEqual(cloud.updates, [[{ id: idOf(2), flag: 1 }]]);
  assert.equal(tab.outbox.countUnsent(), 0);
  // The list has it now, so nothing has to stay.
  assert.equal(phone.records.size, 0);
  assert.deepEqual(tab.seen.get(2), ['0 0', '1 0']);
});

test('marks in a row are one request, with the last value of each field', async () => {
  const tab = await phone.open();
  tab.mark({ stars: 2 }, 1);
  tab.mark({ stars: 3 }, 1);
  tab.mark({ flag: -1 }, 1);
  tab.mark({ flag: 1 }, 4);
  await phone.pass(SECOND);
  assert.deepEqual(cloud.updates, [
    [
      { id: idOf(1), stars: 3, flag: -1 },
      { id: idOf(4), flag: 1 },
    ],
  ]);
});

test('after a reload, unsent marks are there before anything else is, and are sent', async () => {
  const before = await phone.open();
  cloud.isOnline = false;
  before.mark({ flag: -1, stars: 4 }, 3);
  await settle();
  const after = await phone.reload(before);
  assert.deepEqual(after.marksOf(3), [-1, 4]);
  cloud.isOnline = true;
  after.comeBack();
  await phone.pass(SECOND);
  assert.deepEqual(cloud.marksOf(3), [-1, 4]);
  assert.deepEqual(after.seen.get(3), ['-1 4']);
});

test('a mark that the page has lost its answer for does not go back either', async () => {
  const before = await phone.open();
  before.mark({ stars: 5 }, 3);
  // The cloud has it, but the page is closed before the list has it as well.
  const stop = cloud.override(/changes/, () => new Promise<Response>(() => {}));
  await phone.pass(SECOND);
  assert.deepEqual(cloud.marksOf(3), [0, 5]);
  const offline = await phone.reload(before);
  assert.deepEqual(offline.seen.get(3), ['0 5']);
  stop();
  await (await phone.reload(offline)).library.refreshAgain();
  await settle();
  assert.equal(phone.records.size, 0);
  assert.equal(cloud.updates.length, 1);
});

test('other changes that arrive first do not bring the old value back', async () => {
  const tab = await phone.open();
  cloud.isOnline = false;
  tab.mark({ flag: 1 }, 2);
  await settle();
  cloud.isOnline = true;
  // Another device says something about the other field, and about another photo.
  const computer = await new Machine(cloud).open();
  computer.mark({ stars: 4 }, 2, 5);
  await phone.tabs[0]?.library.refreshAgain();
  computer.hide();
  await settle();
  await tab.library.refreshAgain();
  assert.deepEqual(
    [tab.marksOf(2), tab.marksOf(5)],
    [
      [1, 4],
      [0, 4],
    ],
  );
  tab.comeBack();
  await settle();
  assert.deepEqual(cloud.marksOf(2), [1, 4]);
  await computer.library.refreshAgain();
  assert.deepEqual(computer.marksOf(2), [1, 4]);
  assert.deepEqual(tab.seen.get(2), ['0 0', '1 0', '1 4']);
});

test('of two devices with the same field, the last one that the cloud hears counts', async () => {
  const tab = await phone.open();
  const computer = await new Machine(cloud).open();
  cloud.isOnline = false;
  tab.mark({ stars: 1 }, 1);
  await settle();
  cloud.isOnline = true;
  computer.mark({ stars: 5 }, 1);
  computer.hide();
  await settle();
  tab.comeBack();
  await settle();
  assert.deepEqual(cloud.marksOf(1), [0, 1]);
  await computer.library.refreshAgain();
  assert.deepEqual(computer.marksOf(1), [0, 1]);
});

test('a value that changes while it is on its way is sent again', async () => {
  const tab = await phone.open();
  const { promise, resolve: answer } = Promise.withResolvers<void>();
  cloud.delay = promise;
  tab.mark({ stars: 2, flag: 1 }, 1);
  await phone.pass(SECOND);
  tab.mark({ stars: 3 }, 1);
  answer();
  await settle();
  assert.deepEqual(cloud.updates, [
    [{ id: idOf(1), stars: 2, flag: 1 }],
    [{ id: idOf(1), stars: 3 }],
  ]);
  assert.deepEqual([tab.outbox.countUnsent(), tab.marksOf(1)], [0, [1, 3]]);
  // The list with the first value came last, and nobody has seen it.
  assert.deepEqual(tab.seen.get(1), ['0 0', '1 2', '1 3']);
});

test('it waits longer after each failure, and tries at once when something is back', async () => {
  const tab = await phone.open();
  const times: number[] = [];
  const stop = cloud.override(/^PATCH/, () => {
    times.push(phone.clock.now());
    return refusal('CLOUD_UNAVAILABLE', 503);
  });
  tab.mark({ flag: 1 }, 1);
  await phone.pass(3 * 60 * MINUTE);
  const waits = times.slice(1).map((time, index) => (time - (times[index] ?? 0)) / SECOND);
  assert.deepEqual(waits.slice(0, 4), [2, 4, 8, 16]);
  assert.equal(Math.max(...waits), 30 * 60);
  // Someone goes on in the meantime, which is no reason to ask more often.
  const before = times.length;
  tab.mark({ stars: 1 }, 2);
  await phone.pass(MINUTE);
  assert.ok(times.length <= before + 1);
  stop();
  tab.comeBack();
  await settle();
  assert.deepEqual(
    [cloud.marksOf(1), cloud.marksOf(2)],
    [
      [1, 0],
      [0, 1],
    ],
  );
});

test('without a network, it tries again within a minute', async () => {
  const tab = await phone.open();
  cloud.isOnline = false;
  tab.mark({ flag: 1 }, 1);
  await phone.pass(60 * MINUTE);
  cloud.isOnline = true;
  await phone.pass(MINUTE);
  assert.deepEqual(cloud.marksOf(1), [1, 0]);
});

test('someone who leaves the page has it sent at once', async () => {
  const tab = await phone.open();
  tab.mark({ flag: 1 }, 1);
  tab.hide();
  await settle();
  assert.deepEqual(cloud.marksOf(1), [1, 0]);
});

test('all tabs show it, and one of them sends it', async () => {
  const [first, second] = [await phone.open(), await phone.open()];
  first.mark({ stars: 3 }, 2);
  await settle();
  assert.deepEqual(second.marksOf(2), [0, 3]);
  await phone.pass(SECOND);
  assert.equal(cloud.updates.length, 1);
  // The second one has saved the list that has it. The first one has an older list.
  assert.equal(phone.records.size, 0);
  assert.equal(first.library.state.list?.length, 5);
  assert.deepEqual(first.seen.get(2), ['0 0', '0 3']);
  // Another device is later than that.
  const computer = await new Machine(cloud).open();
  computer.mark({ stars: 1 }, 2);
  computer.hide();
  await settle();
  await first.library.refreshAgain();
  assert.deepEqual(first.seen.get(2), ['0 0', '0 3', '0 1']);
});

test('many photos are sent in several requests', async () => {
  cloud = new MarkedCloud(MAX_PHOTOS_PER_UPDATE + 500);
  Object.assign(globalThis, { fetch: cloud.fetch });
  const tab = await new Machine(cloud).open();
  tab.mark({ flag: -1 }, ...Array.from({ length: MAX_PHOTOS_PER_UPDATE + 500 }, (_, i) => i + 1));
  tab.hide();
  await settle();
  assert.deepEqual(
    cloud.updates.map(({ length }) => length),
    [MAX_PHOTOS_PER_UPDATE, 500],
  );
  assert.equal(tab.outbox.countUnsent(), 0);
});

test('many photos go on after an interruption where it was, and so does taking them back', async () => {
  const all = Array.from({ length: 2 * MAX_PHOTOS_PER_UPDATE + 500 }, (_, i) => i + 1);
  cloud = new MarkedCloud(all.length);
  Object.assign(globalThis, { fetch: cloud.fetch });
  phone = new Machine(cloud);
  const sizes = () => cloud.updates.splice(0).map(({ length }) => length);
  const inCloud = () => Map.groupBy(all, (number) => String(cloud.marksOf(number)?.[0]));
  /** The network is gone after the first request, and the page is closed. */
  const interrupt = async (tab: MarkingTab) => {
    const answer = Promise.withResolvers<void>();
    cloud.delay = answer.promise;
    tab.hide();
    await settle();
    cloud.isOnline = false;
    cloud.delay = null;
    answer.resolve();
    await settle();
    assert.deepEqual(sizes(), [MAX_PHOTOS_PER_UPDATE]);
    const next = await phone.reload(tab);
    assert.equal(next.outbox.countUnsent(), MAX_PHOTOS_PER_UPDATE + 500);
    return next;
  };
  const goOn = async (tab: MarkingTab) => {
    cloud.isOnline = true;
    tab.comeBack();
    await settle();
    assert.deepEqual(sizes(), [MAX_PHOTOS_PER_UPDATE, 500]);
    assert.deepEqual([tab.outbox.countUnsent(), phone.records.size], [0, 0]);
  };

  let tab = await phone.open();
  tab.mark({ flag: -1 }, ...all);
  tab = await interrupt(tab);
  // All of them have it on the screen, however far the cloud is.
  assert.ok(all.every((number) => tab.marksOf(number)?.[0] === -1));
  await goOn(tab);
  assert.equal(inCloud().get('-1')?.length, all.length);

  // Every other one was kept before.
  tab.outbox.set(new Map(all.map((number) => [idOf(number), { flag: number % 2 ? 1 : 0 }])));
  tab = await interrupt(tab);
  await goOn(tab);
  assert.deepEqual(
    [inCloud().get('1')?.length, inCloud().get('0')?.length],
    [all.length / 2, all.length / 2],
  );
});

test('a photo that the library does not have anymore is given up', async () => {
  const tab = await phone.open();
  cloud.marks.delete(idOf(2));
  tab.mark({ flag: 1 }, 2, 3);
  await phone.pass(SECOND);
  assert.deepEqual([tab.outbox.countUnsent(), phone.records.size], [0, 0]);
  assert.deepEqual(cloud.marksOf(3), [1, 0]);
});

test('a database that was put back does not keep them here forever', async () => {
  const tab = await phone.open();
  tab.mark({ flag: 1 }, 2);
  const stop = cloud.override(/changes/, () => refusal('CLOUD_UNAVAILABLE', 503));
  await phone.pass(SECOND);
  assert.equal(phone.records.size, 1);
  stop();
  cloud.libraryId = 'older copy';
  cloud.marks.set(idOf(2), { flag: 0, stars: 2, trashed: false, change: 2 });
  await tab.library.refreshAgain();
  await settle();
  assert.deepEqual([tab.marksOf(2), phone.records.size], [[0, 2], 0]);
});

test('when the device cannot store it, it says so once and sends it all the same', async () => {
  const tab = await phone.open();
  phone.isBroken = true;
  cloud.isOnline = false;
  tab.mark({ flag: 1 }, 1);
  tab.mark({ stars: 2 }, 1);
  await phone.pass(MINUTE);
  assert.deepEqual([tab.warnings, tab.isHeld], [1, true]);
  assert.deepEqual(tab.marksOf(1), [1, 2]);
  cloud.isOnline = true;
  tab.comeBack();
  await settle();
  assert.deepEqual(cloud.marksOf(1), [1, 2]);
  await phone.pass(MINUTE);
  assert.deepEqual([tab.isHeld, tab.marksOf(1)], [false, [1, 2]]);
});

test('a mark in a database that was put back is not in the list from before', async () => {
  const [tab, other] = [await phone.open(), await phone.open()];
  cloud.libraryId = 'older copy';
  tab.mark({ stars: 5 }, 2);
  await phone.pass(SECOND);
  assert.deepEqual(cloud.marksOf(2), [0, 5]);
  await other.library.refreshAgain();
  await tab.library.refreshAgain();
  await settle();
  assert.deepEqual(
    [tab.seen.get(2), other.seen.get(2)],
    [
      ['0 0', '0 5'],
      ['0 0', '0 5'],
    ],
  );
  assert.equal(phone.records.size, 0);
});

test('nor after a reload, while the new list is not there yet', async () => {
  const before = await phone.open();
  cloud.libraryId = 'older copy';
  const stop = cloud.override(/changes/, () => refusal('CLOUD_UNAVAILABLE', 503));
  before.mark({ stars: 5 }, 2);
  await phone.pass(SECOND);
  const after = await phone.reload(before);
  assert.deepEqual(after.seen.get(2), ['0 5']);
  stop();
  await after.library.refreshAgain();
  await settle();
  assert.deepEqual([after.seen.get(2), phone.records.size], [['0 5'], 0]);
});

test('without anything to lose, nobody hears that the device cannot be read', async () => {
  phone.isUnreadable = true;
  const tab = await phone.open();
  await phone.pass(MINUTE);
  assert.equal(tab.warnings, 0);
  tab.mark({ flag: 1 }, 1);
  await settle();
  assert.deepEqual([tab.warnings, tab.isHeld], [1, true]);
});

// ---- Photos on their way to the cloud

const queued = (number: number, change: Partial<QueuedFile> = {}): QueuedFile =>
  ({
    ...{ id: idOf(number), photo: idOf(number), photoId: null, joins: null },
    ...change,
  }) as QueuedFile;

test('a mark waits until the cloud has heard of the photo', async () => {
  const tab = await phone.open([queued(8)]);
  tab.setLocal(idOf(8));
  tab.mark({ stars: 4 }, 8);
  assert.deepEqual(tab.marksOf(8), [0, 4]);
  await phone.pass(MINUTE);
  assert.equal(cloud.updates.length, 0);

  cloud.addPhoto(idOf(8));
  tab.changeFiles(queued(8, { photoId: idOf(8) }));
  await phone.pass(SECOND);
  assert.deepEqual(cloud.marksOf(8), [0, 4]);
  assert.deepEqual(tab.seen.get(8), ['0 0', '0 4']);
});

test('a mark goes along when the photo turns out to be one of the library', async () => {
  const tab = await phone.open([queued(8)]);
  tab.setLocal(idOf(8));
  tab.mark({ stars: 4, flag: 1 }, 8);
  // Said about the photo of the library itself.
  tab.mark({ flag: -1 }, 2);
  cloud.isOnline = false;
  await settle();
  tab.changeFiles(queued(8, { photoId: idOf(2) }));
  // The library may still call it what it was called.
  assert.deepEqual(
    [tab.marksOf(8), tab.marksOf(2)],
    [
      [-1, 4],
      [-1, 4],
    ],
  );
  tab.setLocal(idOf(2));
  // Someone may still have it open, or undo something.
  tab.mark({ stars: 3 }, 8);
  await settle();
  assert.deepEqual([...phone.records.keys()], [idOf(2)]);
  cloud.isOnline = true;
  tab.comeBack();
  await settle();
  assert.deepEqual(cloud.updates, [[{ id: idOf(2), stars: 3, flag: -1 }]]);
});

test('a mark on the import is newer than one that the cloud has for that photo', async () => {
  const tab = await phone.open([queued(8)]);
  tab.setLocal(idOf(8));
  // The cloud has it, but no list yet.
  const stop = cloud.override(/changes/, () => refusal('CLOUD_UNAVAILABLE', 503));
  tab.mark({ stars: 2, flag: -1 }, 2);
  await phone.pass(SECOND);
  assert.deepEqual(cloud.marksOf(2), [-1, 2]);
  tab.mark({ stars: 4 }, 8);
  tab.changeFiles(queued(8, { photoId: idOf(2) }));
  assert.deepEqual(tab.marksOf(2), [-1, 4]);
  stop();
  await phone.pass(SECOND);
  assert.deepEqual(cloud.marksOf(2), [-1, 4]);
  assert.equal(phone.records.size, 0);
});

test('a mark from a tab that only knows the old id goes along as well', async () => {
  const other = await phone.open([queued(8)]);
  const tab = await phone.open([queued(8, { photoId: idOf(2) })]);
  other.setLocal(idOf(8));
  tab.changeFiles();
  other.mark({ stars: 4 }, 8);
  await phone.pass(SECOND);
  assert.deepEqual(cloud.updates, [[{ id: idOf(2), stars: 4 }]]);
  assert.deepEqual(tab.seen.get(2), ['0 0', '0 4']);
  assert.equal(phone.records.size, 0);
});

test('nor is it lost when the device can only be read after the queue', async () => {
  const before = await phone.open([queued(8)]);
  before.setLocal(idOf(8));
  cloud.isOnline = false;
  before.mark({ stars: 4 }, 8);
  await settle();
  phone.close(before);
  phone.isUnreadable = true;
  const tab = await phone.open([queued(8, { photoId: idOf(2) })]);
  tab.changeFiles();
  cloud.isOnline = true;
  phone.isUnreadable = false;
  await phone.pass(MINUTE);
  assert.deepEqual(cloud.updates, [[{ id: idOf(2), stars: 4 }]]);
  assert.deepEqual([cloud.marksOf(2), phone.records.size], [[0, 4], 0]);
});

test('whoever gives back a photo too late hears of it, and only then', async () => {
  for (const number of [1, 2, 3]) cloud.setTrashed(number);
  const tab = await phone.open();
  cloud.erase(idOf(1), idOf(2), idOf(4));
  tab.mark({ trashed: false }, 1, 2, 3);
  // Nobody has to know that a star is gone.
  tab.mark({ stars: 3 }, 4);
  await phone.pass(SECOND);
  assert.deepEqual(tab.tooLate, [2]);
  assert.deepEqual(tab.places, { library: [5, 3], trash: [] });
  assert.equal(phone.records.size, 0);
  tab.mark({ stars: 1 }, 5);
  await phone.pass(SECOND);
  assert.deepEqual(tab.tooLate, [2]);
});

test('also after the page was opened again, and in every tab', async () => {
  cloud.setTrashed(1);
  const before = await phone.open();
  cloud.isOnline = false;
  before.mark({ trashed: false }, 1);
  await settle();
  phone.close(before);
  const [first, second] = [await phone.open(), await phone.open()];
  cloud.erase(idOf(1));
  cloud.isOnline = true;
  second.comeBack();
  await settle();
  assert.deepEqual([first.tooLate, second.tooLate], [[1], [1]]);
});

test('someone who has deleted it again meanwhile misses nothing', async () => {
  cloud.setTrashed(1);
  const tab = await phone.open();
  cloud.erase(idOf(1));
  const answer = Promise.withResolvers<void>();
  cloud.delay = answer.promise;
  tab.mark({ trashed: false }, 1);
  await phone.pass(SECOND);
  tab.mark({ trashed: true }, 1);
  answer.resolve();
  await phone.pass(SECOND);
  assert.deepEqual(tab.tooLate, []);
  assert.equal(phone.records.size, 0);
});
