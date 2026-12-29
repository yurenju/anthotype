// Which photos are in the library and which are in the trash, on devices that
// change them and also hear of each other.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { cloud as login } from '../cloud/api.ts';
import { refusal } from '../import/testing/cloud.ts';
import {
  BYTES,
  idOf,
  Machine,
  MarkedCloud,
  type MarkingTab,
  settle,
} from '../outbox/testing/devices.ts';

const SECOND = 1000;
const DAY = 24 * 3600 * SECOND;

let cloud: MarkedCloud;
let phone: Machine;
beforeEach(() => {
  cloud = new MarkedCloud(5);
  phone = new Machine(cloud);
  Object.assign(globalThis, { window: globalThis, fetch: cloud.fetch });
  login.set({ state: 'logged-in', expired: false });
});
/** Someone else has done it. */
const changeInCloud = (number: number, trashed: boolean): void => {
  const id = idOf(number);
  const marks = cloud.marks.get(id);
  if (marks) cloud.marks.set(id, { ...marks, trashed, change: ++cloud.change });
};

test('a deleted photo moves to the trash at once, and to the cloud', async () => {
  const tab = await phone.open();
  assert.deepEqual(tab.places, { library: [5, 4, 3, 2, 1], trash: [] });
  tab.mark({ stars: 3 }, 2);
  tab.mark({ trashed: true }, 2, 4);
  assert.deepEqual(tab.places, { library: [5, 3, 1], trash: [4, 2] });
  await phone.pass(SECOND);
  assert.deepEqual(tab.places, { library: [5, 3, 1], trash: [4, 2] });
  assert.equal(cloud.marks.get(idOf(2))?.trashed, true);
  assert.equal(phone.records.size, 0);
  const { trash, trashBytes } = tab.library.state;
  assert.equal(trash.at(trash.indexOf(idOf(2))).stars, 3);
  assert.equal(trashBytes.get(idOf(2)), BYTES);

  tab.mark({ trashed: false }, 2);
  assert.deepEqual(tab.places, { library: [5, 3, 2, 1], trash: [4] });
  await phone.pass(SECOND);
  assert.deepEqual(tab.places, { library: [5, 3, 2, 1], trash: [4] });
  assert.deepEqual([tab.marksOf(2), phone.records.size], [[0, 3], 0]);
});

test('without a network, the trash can be seen after a reload, and photos come back', async () => {
  for (const number of [1, 2, 3]) changeInCloud(number, true);
  const before = await phone.open();
  assert.deepEqual(before.places, { library: [5, 4], trash: [3, 2, 1] });
  cloud.isOnline = false;
  before.mark({ trashed: false }, 2);
  before.mark({ trashed: true }, 5);
  await settle();
  const after = await phone.reload(before);
  assert.deepEqual(after.places, { library: [4, 2], trash: [5, 3, 1] });
  assert.equal(after.library.state.isTrashKnown, true);
  cloud.isOnline = true;
  after.comeBack();
  await settle();
  assert.deepEqual(after.places, { library: [4, 2], trash: [5, 3, 1] });
  assert.deepEqual(
    [2, 5].map((number) => cloud.marks.get(idOf(number))?.trashed),
    [false, true],
  );
});

test('what other devices do is never half there', async () => {
  const tab = await phone.open();
  const places = new Set<string>();
  tab.library.store.subscribe(() => places.add(JSON.stringify(tab.places)));
  changeInCloud(2, true);
  await tab.library.refreshAgain();
  changeInCloud(2, false);
  changeInCloud(3, true);
  await tab.library.refreshAgain();
  cloud.erase(idOf(3));
  await tab.library.refreshAgain();
  assert.deepEqual(
    [...places].map((text) => JSON.parse(text)),
    [
      { library: [5, 4, 3, 2, 1], trash: [] },
      { library: [5, 4, 3, 1], trash: [2] },
      { library: [5, 4, 2, 1], trash: [3] },
      { library: [5, 4, 2, 1], trash: [] },
    ].slice(places.size === 4 ? 0 : 1),
  );
});

test('the trash is only asked for when something of it has changed', async () => {
  const tab = await phone.open();
  const asked = () => cloud.count(/trash/);
  assert.equal(asked(), 1);
  tab.mark({ stars: 1 }, 1);
  await phone.pass(SECOND);
  assert.deepEqual([asked(), tab.marksOf(1)], [1, [0, 1]]);
  const after = await phone.reload(tab);
  assert.equal(asked(), 1);
  assert.equal(after.library.state.isTrashKnown, true);
});

/** What someone sees in the trash, from top to bottom. */
const groupsOf = ({ places, library }: MarkingTab) =>
  places.trash.map((number, index) => [library.state.trash.groups?.[index], number]);
/** In the cloud, whose clock the test sets. */
const throwAway = (number: number, daysLeft: number) => {
  cloud.ends.set(idOf(number), cloud.now() + daysLeft * DAY);
  changeInCloud(number, true);
};

test('the trash is sorted by the days that are left, and then by time', async () => {
  throwAway(1, 28);
  throwAway(2, 3.5);
  throwAway(3, 28);
  throwAway(4, 0);
  const tab = await phone.open();
  assert.deepEqual(groupsOf(tab), [
    [28, 3],
    [28, 1],
    [4, 2],
    [0, 4],
  ]);
  // One that was just deleted here has all of its time, also before the cloud knows.
  tab.mark({ trashed: true }, 5);
  assert.deepEqual(groupsOf(tab)[0], [30, 5]);
  await phone.pass(SECOND);
  assert.deepEqual(groupsOf(tab)[0], [30, 5]);
});

test('without a network, the days go on', async () => {
  cloud.now = phone.clock.now;
  throwAway(1, 28);
  throwAway(2, 2);
  const before = await phone.open();
  cloud.isOnline = false;
  await phone.pass(DAY);
  // Someone who left the page open opens the trash.
  before.library.watchDays();
  assert.deepEqual(groupsOf(before), [
    [27, 1],
    [1, 2],
  ]);
  await phone.pass(DAY);
  const after = await phone.reload(before);
  assert.deepEqual(groupsOf(after), [
    [26, 1],
    [0, 2],
  ]);
});

test('while someone looks at the trash, the days go on by themselves', async () => {
  cloud.now = phone.clock.now;
  throwAway(1, 28);
  throwAway(2, 2.25);
  const tab = await phone.open();
  let drawn = 0;
  tab.library.store.subscribe(() => drawn++);
  // Nobody sees it yet.
  await phone.pass(DAY / 2);
  assert.equal(drawn, 0);
  const stop = tab.library.watchDays();
  assert.deepEqual(groupsOf(tab), [
    [28, 1],
    [2, 2],
  ]);
  drawn = 0;
  await phone.pass(DAY / 2 - 1);
  assert.equal(drawn, 0);
  await phone.pass(1);
  assert.deepEqual(groupsOf(tab), [
    [27, 1],
    [2, 2],
  ]);
  await phone.pass(DAY / 4);
  assert.deepEqual(groupsOf(tab), [
    [27, 1],
    [1, 2],
  ]);
  // Each photo has its own time, and one timer is enough for all.
  assert.equal(drawn, 2);
  await phone.pass(DAY);
  assert.deepEqual(groupsOf(tab), [
    [26, 1],
    [0, 2],
  ]);
  stop();
  drawn = 0;
  await phone.pass(5 * DAY);
  assert.equal(drawn, 0);
});

test('the clock of the device does not matter', async () => {
  cloud.now = () => phone.clock.now() + 400 * DAY;
  throwAway(1, 28);
  const tab = await phone.open();
  assert.deepEqual(groupsOf(tab), [[28, 1]]);
  cloud.isOnline = false;
  const after = await phone.reload(tab);
  assert.deepEqual(groupsOf(after), [[28, 1]]);
  cloud.isOnline = true;
  // Someone has set the clock.
  cloud.now = phone.clock.now;
  cloud.ends.set(idOf(1), 28 * DAY);
  changeInCloud(1, true);
  await after.library.refreshAgain();
  assert.deepEqual(groupsOf(after), [[28, 1]]);
});

test('a clock that is set right counts again, although no photo has changed', async () => {
  let ahead = 0;
  cloud.now = () => phone.clock.now() + ahead;
  throwAway(1, 28);
  const tab = await phone.open();
  ahead = 5 * DAY;
  await tab.library.refreshAgain();
  assert.deepEqual(groupsOf(tab), [[23, 1]]);
});

test('a trash that an older page has saved is fetched again', async () => {
  throwAway(1, 28);
  throwAway(2, 3);
  phone.close(await phone.open());
  const { trash, ahead: _, ...rest } = phone.list ?? assert.fail();
  const { ends: __, ...old } = trash ?? assert.fail();
  phone.list = { ...rest, trash: old };
  cloud.isOnline = false;
  const offline = await phone.open();
  // Not a number that someone would believe.
  assert.deepEqual(groupsOf(offline), [
    [-1, 2],
    [-1, 1],
  ]);
  cloud.isOnline = true;
  const online = await phone.reload(offline);
  assert.deepEqual(groupsOf(online), [
    [28, 1],
    [3, 2],
  ]);
});

test('an older cloud that does not know the days is asked again next time', async () => {
  cloud.isWithoutDays = true;
  throwAway(1, 28);
  let tab = await phone.open();
  assert.deepEqual(groupsOf(tab), [[-1, 1]]);
  assert.ok((await countRequests(tab.library.refreshAgain)) < 10);
  assert.equal(tab.library.state.confirmed, true);
  cloud.isWithoutDays = false;
  await tab.library.refreshAgain();
  assert.deepEqual(groupsOf(tab), [[28, 1]]);
  // In the middle of an update, an answer may come from the older one again.
  cloud.isWithoutDays = true;
  throwAway(2, 3);
  await tab.library.refreshAgain();
  cloud.isWithoutDays = false;
  tab = await phone.reload(tab);
  assert.deepEqual(groupsOf(tab), [
    [28, 1],
    [3, 2],
  ]);
});

test('until the trash is known, that is said', async () => {
  changeInCloud(1, true);
  const stop = cloud.override(/trash/, () => refusal('CLOUD_UNAVAILABLE', 503));
  const tab = await phone.open();
  assert.deepEqual(tab.places, { library: [5, 4, 3, 2], trash: [] });
  assert.equal(tab.library.state.isTrashKnown, false);
  tab.mark({ trashed: true }, 2);
  assert.deepEqual(tab.places, { library: [5, 4, 3], trash: [2] });
  stop();
  await tab.library.refreshAgain();
  assert.deepEqual(tab.places, { library: [5, 4, 3], trash: [2, 1] });
  assert.equal(tab.library.state.isTrashKnown, true);
});

test('an older page that has gone on with the list has not lost what is in the trash', async () => {
  const tab = await phone.open();
  changeInCloud(1, true);
  changeInCloud(2, true);
  // It knows nothing of the trash, and keeps what it does not know.
  const old = phone.list;
  assert.ok(old);
  await tab.library.refreshAgain();
  const now = phone.list;
  assert.ok(now);
  phone.list = { ...now, ...(old.trash && { trash: old.trash }) };
  const after = await phone.reload(tab);
  assert.deepEqual(after.places, { library: [5, 4, 3], trash: [2, 1] });
});

test('a photo comes back after it was deleted again elsewhere', async () => {
  const tab = await phone.open();
  changeInCloud(2, true);
  await tab.library.refreshAgain();
  cloud.isOnline = false;
  tab.mark({ trashed: false }, 2);
  cloud.isOnline = true;
  changeInCloud(2, true);
  // The list is new, and what was said here is not in it.
  await tab.library.refreshAgain();
  assert.deepEqual(tab.places.trash, []);
  tab.hide();
  await settle();
  assert.deepEqual(tab.places, { library: [5, 4, 3, 2, 1], trash: [] });
});

test('a photo on its way to the cloud can be deleted and comes back', async () => {
  const tab = await phone.open();
  tab.setLocal(idOf(8), idOf(3));
  tab.mark({ trashed: true }, 8, 3);
  assert.deepEqual(tab.places, { library: [5, 4, 2, 1], trash: [8, 3] });
  cloud.addPhoto(idOf(8));
  await tab.library.refreshAgain();
  await phone.pass(SECOND);
  assert.deepEqual(tab.places, { library: [5, 4, 2, 1], trash: [8, 3] });
  // Its files still wait here.
  const { trash } = tab.library.state;
  assert.equal(trash.at(0).backedUp, false);
  tab.setLocal();
  assert.equal(tab.library.state.trash.at(0).backedUp, true);
  tab.mark({ trashed: false }, 8);
  assert.deepEqual(tab.places, { library: [8, 5, 4, 2, 1], trash: [3] });
});

test('another copy of the database begins with another trash', async () => {
  changeInCloud(1, true);
  const tab = await phone.open();
  assert.deepEqual(tab.places.trash, [1]);
  cloud.libraryId = 'older copy';
  changeInCloud(1, false);
  changeInCloud(2, true);
  await tab.library.refreshAgain();
  assert.deepEqual(tab.places, { library: [5, 4, 3, 1], trash: [2] });
});

test('says which photos are gone for good, and not which are only in the trash', async () => {
  const tab = await phone.open();
  const gone: number[][] = [];
  tab.library.onGone((ids) => gone.push(ids.map((id) => Number(id.slice(0, 8)))));
  changeInCloud(1, true);
  changeInCloud(2, true);
  await tab.library.refreshAgain();
  assert.deepEqual(gone, []);
  // One of them was never seen in the trash.
  cloud.erase(idOf(2), idOf(3));
  await tab.library.refreshAgain();
  assert.deepEqual(gone, [[2, 3]]);
});

/** Without an end, this would hang. */
async function countRequests(work: () => Promise<unknown>): Promise<number> {
  const before = cloud.requests.length;
  const { fetch } = cloud;
  Object.assign(globalThis, {
    fetch: (...all: Parameters<typeof fetch>) =>
      cloud.requests.length - before < 100 ? fetch(...all) : Promise.reject(new Error('no end')),
  });
  await work();
  Object.assign(globalThis, { fetch });
  return cloud.requests.length - before;
}

for (const isOld of [false, true]) {
  const name = isOld ? 'an older cloud' : 'the cloud';
  test(`numbers of ${name} that belong to no photo do not keep a device busy`, async () => {
    cloud.isOld = isOld;
    // This device has the list, but a page without a trash has saved it.
    phone.close(await phone.open());
    const { trash: _, ...list } = phone.list ?? assert.fail();
    phone.list = list;
    cloud.writeNothing();
    assert.ok((await countRequests(() => phone.open())) < 10);
    const [tab] = phone.tabs;
    assert.ok(tab);
    const { library } = tab;
    assert.deepEqual([library.state.confirmed, library.state.isTrashKnown], [true, true]);
    changeInCloud(1, true);
    cloud.writeNothing();
    assert.ok((await countRequests(library.refreshAgain)) < 10);
    changeInCloud(2, true);
    changeInCloud(1, false);
    assert.ok((await countRequests(library.refreshAgain)) < 10);
    assert.equal(library.state.confirmed, true);
    assert.deepEqual(tab.places, { library: [5, 4, 3, 1], trash: [2] });
  });
}

test('a cloud whose numbers never fit together does not keep a device busy', async () => {
  const tab = await phone.open();
  const { library } = tab;
  changeInCloud(1, true);
  // Each answer has a newer one, and they say nothing.
  const next = (more: boolean) => () =>
    Response.json({ library: cloud.libraryId, photos: [], change: ++cloud.change, more });
  const stop = cloud.override(/(photos|trash)\/changes/, next(false));
  phone.list = null;
  const first = await phone.open();
  assert.ok((await countRequests(first.library.refreshAgain)) < 40);
  stop();
  // Or it says that there is more, but not what.
  const change = library.shownAt?.change;
  const again = { library: cloud.libraryId, photos: [], change, more: true };
  const stopAgain = cloud.override(/(photos|trash)\/changes/, () => Response.json(again));
  assert.ok((await countRequests(library.refreshAgain)) < 40);
  assert.equal(library.state.confirmed, false);
  stopAgain();
  await library.refreshAgain();
  assert.deepEqual(tab.places, { library: [5, 4, 3, 2], trash: [1] });
});
