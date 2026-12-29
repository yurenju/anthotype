// What becomes of the steps when more than one device edits, and when nothing
// gets through. The devices and the cloud are made up, see testing/machine.ts.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { FakeCloud, refusal } from '../import/testing/cloud.ts';
import { file, settle } from '../testing/edit-page.ts';
import { isSynced } from './state.ts';
import { countUnsynced } from './status.ts';
import { addToLibrary, hashOf, Machine, type SyncedTab } from './testing/machine.ts';

let cloud: FakeCloud;
let phone: Machine;
let computer: Machine;
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  Object.assign(file, { problem: null, before: null, kind: 'raw' });
  cloud = new FakeCloud();
  phone = new Machine(cloud, 'phone-1', 'phone');
  computer = new Machine(cloud, 'computer-1', 'computer');
  addToLibrary(cloud, 'a.dng');
});
afterEach(() => {
  for (const { tabs } of [phone, computer]) for (const { bugs } of tabs) assert.deepEqual(bugs, []);
  mock.restoreAll();
});

const PUT = /^PUT .*\/edits$/;
/** Names of the steps in the cloud. */
function inCloud(name = 'a.dng'): (string | undefined)[] {
  const { ids = [], contents } = cloud.edits.get(hashOf(name)) ?? {};
  return ids.map((id) => (contents?.get(id) as { name?: string } | undefined)?.name);
}
async function edited(machine: Machine, ...steps: number[]): Promise<SyncedTab> {
  const page = await machine.visit();
  await page.open('a.dng', cloud.edits.has(hashOf('a.dng')));
  for (const step of steps) await page.edit(step);
  return page;
}
const settled = async () => {
  for (let i = 0; i < 4; i++) await settle();
};

test('every step gets to the cloud, and to the next device', async () => {
  const page = await edited(phone, 0.5, 1);
  assert.deepEqual(inCloud(), ['打開照片', '曝光 0.5', '曝光 1']);
  assert.equal(page.isSynced('a.dng'), true);
  page.tab.editor.goToStep(1);
  await settled();

  const other = await edited(computer);
  assert.deepEqual(other.steps, ['打開照片', '曝光 0.5', '曝光 1']);
  assert.equal(other.tab.params.exposure, 0.5);
  assert.equal(other.tab.editor.state.history.steps[1]?.by?.kind, 'phone');
  // Only looking at it sends nothing.
  const sent = cloud.count(PUT);
  await computer.wait(5000);
  assert.equal(cloud.count(PUT), sent);
  assert.equal(other.isSynced('a.dng'), true);
});

test('the steps of an image get to the next device too', async () => {
  file.kind = 'image';
  addToLibrary(cloud, 'b.jpg');
  const page = await phone.visit();
  await page.open('b.jpg');
  await page.edit(0.5);
  assert.equal(page.isSynced('b.jpg'), true);
  const other = await computer.visit();
  await other.open('b.jpg', true);
  assert.deepEqual(other.steps, ['打開照片', '曝光 0.5']);
  // They begin like those of an image and not of a RAW.
  assert.equal(other.tab.editor.state.history.steps[0]?.params.sharpen, 0);
  assert.equal(computer.photo('b.jpg').photo.kind, 'image');
  await other.edit(1);
  await page.return();
  assert.deepEqual(page.steps, ['打開照片', '曝光 0.5', '曝光 1']);
});

async function openAs(page: SyncedTab, name: string, isEdited = false): Promise<void> {
  file.kind = name.endsWith('.jpg') ? 'image' : 'raw';
  const opened = await page.open(name, isEdited);
  assert.equal(opened.ok, true);
}

test('the files of a photo have steps of their own, on every device', async () => {
  addToLibrary(cloud, 'a.jpg', 'a.dng');
  addToLibrary(cloud, 'a.orf', 'a.dng');
  const page = await phone.visit();
  for (const [i, name] of ['a.dng', 'a.jpg', 'a.orf'].entries()) {
    await openAs(page, name);
    await page.edit(i + 1);
    assert.equal(page.isSynced(name), true);
  }
  // Going on with the first one changes nothing about the others.
  await openAs(page, 'a.dng');
  await page.edit(4);
  assert.deepEqual(inCloud('a.dng'), ['打開照片', '曝光 1', '曝光 4']);
  assert.deepEqual(inCloud('a.jpg'), ['打開照片', '曝光 2']);
  assert.deepEqual(inCloud('a.orf'), ['打開照片', '曝光 3']);
  page.tab.editor.goToStep(0);
  await settled();
  const other = await computer.visit();
  for (const name of ['a.jpg', 'a.orf']) {
    await openAs(other, name, true);
    assert.equal(other.steps.length, 2);
    assert.notEqual(other.tab.params.exposure, 0);
  }
  assert.equal(other.status.get().problems.size, 0);
});

test('two devices without a network edit the JPG and the RAW, and both stay', async () => {
  addToLibrary(cloud, 'a.jpg', 'a.dng');
  const [page, other] = [await phone.visit(), await computer.visit()];
  await openAs(page, 'a.jpg');
  await openAs(other, 'a.dng');
  cloud.isOnline = false;
  await other.edit(1);
  await phone.wait(5000);
  await page.edit(2);
  await page.leave();
  await other.leave();
  cloud.isOnline = true;
  // The one that was edited first comes last.
  await page.return();
  await phone.wait(60_000);
  await other.return();
  await computer.wait(60_000);
  assert.deepEqual(inCloud('a.jpg'), ['打開照片', '曝光 2']);
  assert.deepEqual(inCloud('a.dng'), ['打開照片', '曝光 1']);
  assert.equal(cloud.shownFile(hashOf('a.dng')), hashOf('a.jpg'));
});

/** The Worker from before, which only took steps of one file of the photo. */
const refuseOtherFile = () =>
  cloud.override(new RegExp(`${hashOf('a.dng')}/edits`), () =>
    Response.json(
      { error: { code: 'EDITS_OF_OTHER_FILE', stage: 'library', message: '' } },
      { status: 409 },
    ),
  );

test('steps that the cloud refused because of the other file are sent by themselves', async () => {
  for (const isNewPage of [true, false]) {
    cloud = new FakeCloud();
    phone = new Machine(cloud, 'phone-1', 'phone');
    addToLibrary(cloud, 'a.dng');
    const update = refuseOtherFile();
    const page = await phone.visit();
    // From the edit page, which never asks the cloud.
    const edits = await phone.open();
    await edits.choose('a.dng');
    await edits.edit(1);
    void edits.photos.close();
    await phone.wait(60_000);
    assert.equal(page.isSynced('a.dng'), false);
    update();
    if (isNewPage) {
      page.tab.close();
      await phone.visit();
      await settled();
    } else await phone.wait(31 * 60_000);
    assert.deepEqual(inCloud('a.dng'), ['打開照片', '曝光 1']);
    assert.deepEqual(
      [...phone.stored.values()].map(({ photo }) => isSynced(photo)),
      [true],
    );
  }
});

/**
 * Two RAWs shared their steps before every file got its own. They stay with one
 * of them, and this device still has a record of the other one.
 */
async function sharedBefore(page: SyncedTab): Promise<void> {
  addToLibrary(cloud, 'a.orf', 'a.dng');
  await openAs(page, 'a.orf');
  await page.edit(1);
  await page.leave();
  await phone.wait(60_000);
  assert.equal(page.isSynced('a.orf'), true);
}
const moveSteps = () => {
  const shared = cloud.edits.get(hashOf('a.orf'));
  assert.ok(shared);
  cloud.edits.set(hashOf('a.dng'), shared);
  cloud.edits.delete(hashOf('a.orf'));
};

test('a second RAW that shared its steps gets them back when someone goes on with it', async () => {
  const page = await phone.visit();
  await sharedBefore(page);
  moveSteps();
  const sent = cloud.count(PUT);
  await page.return();
  await phone.wait(60 * 60_000);
  assert.equal(cloud.count(PUT), sent, 'nobody has touched it');
  await openAs(page, 'a.orf', true);
  assert.deepEqual(page.steps, ['打開照片', '曝光 1']);
  await page.edit(2);
  assert.equal(page.isSynced('a.orf'), true);
  assert.deepEqual(inCloud('a.orf'), ['打開照片', '曝光 1', '曝光 2']);
  assert.deepEqual(inCloud('a.dng'), ['打開照片', '曝光 1']);
  const requests = cloud.requests.length;
  await phone.wait(60 * 60_000);
  assert.ok(cloud.count(PUT) <= sent + 3 && cloud.requests.length < requests + 5);
});

test('steps of a second RAW that waited or got no answer are not lost either', async () => {
  for (const isLost of [true, false]) {
    cloud = new FakeCloud();
    phone = new Machine(cloud, 'phone-1', 'phone');
    addToLibrary(cloud, 'a.dng');
    const page = await phone.visit();
    await sharedBefore(page);
    await openAs(page, 'a.orf', true);
    // Either it never went out, or only the answer is missing.
    const stop = isLost
      ? cloud.override(PUT, () => {
          throw new TypeError('no answer');
        })
      : () => void (cloud.isOnline = true);
    if (!isLost) cloud.isOnline = false;
    await page.edit(2);
    await page.leave();
    moveSteps();
    stop();
    await page.return();
    await phone.wait(60_000);
    assert.deepEqual(inCloud('a.orf'), ['打開照片', '曝光 1', '曝光 2']);
    assert.equal(page.isSynced('a.orf'), true);
    assert.equal(page.status.get().problems.size, 0);
    const requests = cloud.requests.length;
    await phone.wait(60 * 60_000);
    assert.ok(cloud.requests.length < requests + 5);
  }
});

test('a photo that was only opened sends nothing', async () => {
  const page = await edited(phone);
  await phone.wait(60_000);
  assert.equal(page.isSynced('a.dng'), true);
  assert.equal(cloud.count(PUT), 0);
});

test('only what is new is sent', async () => {
  const page = await edited(phone, 0.5, 1);
  const bodies: { steps: unknown[]; ids: string[] }[] = [];
  const stop = cloud.override(PUT, (init) => {
    bodies.push(JSON.parse(init.body as string));
    return refusal('DATABASE_BUSY', 503);
  });
  await page.edit(2);
  page.tab.editor.goToStep(1);
  await settled();
  assert.deepEqual([bodies[0]?.steps.length, bodies[0]?.ids.length], [1, 1]);
  stop();
  await phone.wait(5000);
  assert.deepEqual(inCloud(), ['打開照片', '曝光 0.5', '曝光 1', '曝光 2']);
  assert.equal(cloud.edits.get(hashOf('a.dng'))?.current, 1);
});

test('without a network, editing goes on and is sent later', async () => {
  const page = await edited(phone, 0.5);
  cloud.isOnline = false;
  await page.edit(1);
  await page.edit(2);
  assert.equal(page.isSynced('a.dng'), false);
  assert.equal(page.status.get().trouble, 'OFFLINE');
  assert.equal(page.tab.photos.isStored, true);
  cloud.isOnline = true;
  await page.return();
  assert.deepEqual(inCloud(), ['打開照片', '曝光 0.5', '曝光 1', '曝光 2']);
  assert.equal(page.status.get().trouble, null);
  assert.equal(page.isSynced('a.dng'), true);
});

test('when nobody comes back, it tries again by itself, but less and less often', async () => {
  const page = await edited(phone, 0.5);
  let tries = 0;
  const stop = cloud.override(PUT, () => {
    tries++;
    return refusal('CLOUD_UNAVAILABLE', 503);
  });
  await page.edit(1);
  await phone.wait(60 * 60_000);
  assert.ok(tries > 5 && tries < 20, `${tries} tries in an hour`);
  stop();
  await phone.wait(31 * 60_000);
  assert.equal(page.isSynced('a.dng'), true);
});

test('a wait that ends while other photos are sent is not forgotten', async () => {
  const page = await edited(phone, 0.5);
  addToLibrary(cloud, 'b.dng');
  cloud.isOnline = false;
  await page.edit(1);
  await page.leave();
  await page.open('b.dng');
  await page.edit(1);
  await page.leave();
  cloud.isOnline = true;
  // The first one fails, and the second one takes longer than the wait for that.
  let requests = 0;
  const { fetch } = cloud;
  const slow = Promise.withResolvers<void>();
  const slowly: typeof fetch = async (path, init) => {
    if (init?.method !== 'PUT' || !String(path).endsWith('/edits')) return fetch(path, init);
    if (++requests === 1) return refusal('DATABASE_BUSY', 503);
    if (requests === 2) await slow.promise;
    return fetch(path, init);
  };
  Object.assign(cloud, { fetch: slowly });
  await page.return();
  await phone.wait(10_000);
  slow.resolve();
  await settled();
  await phone.wait(60_000);
  assert.deepEqual([page.isSynced('a.dng'), page.isSynced('b.dng')], [true, true]);
});

test('an expired login does not interrupt anyone', async () => {
  const page = await edited(phone, 0.5);
  cloud.isLoggedIn = false;
  await page.edit(1);
  assert.equal(page.status.get().trouble, 'LOGIN_REQUIRED');
  await page.edit(2);
  assert.deepEqual(page.steps, ['打開照片', '曝光 0.5', '曝光 1', '曝光 2']);
  cloud.isLoggedIn = true;
  await page.return();
  assert.equal(page.isSynced('a.dng'), true);
  assert.equal(page.status.get().trouble, null);
});

test('the next visit sends what is left, without opening the photo', async () => {
  const page = await edited(phone, 0.5);
  cloud.isOnline = false;
  await page.edit(1);
  page.tab.close();
  cloud.isOnline = true;
  const next = await phone.visit();
  assert.equal(next.tab.state.open, null);
  assert.deepEqual(inCloud(), ['打開照片', '曝光 0.5', '曝光 1']);
  assert.equal(next.isSynced('a.dng'), true);
});

test('a lost answer duplicates nothing', async () => {
  const page = await edited(phone, 0.5);
  // The cloud has it, but nobody hears of it.
  cloud.override(
    PUT,
    async (init) => {
      const path = `/api/files/${hashOf('a.dng')}/edits`;
      await cloud.fetch(path, { ...init, method: 'PUT' });
      throw new TypeError('Failed to fetch');
    },
    1,
  );
  await page.edit(1);
  assert.equal(page.isSynced('a.dng'), false);
  await page.edit(2);
  await page.return();
  assert.deepEqual(inCloud(), ['打開照片', '曝光 0.5', '曝光 1', '曝光 2']);
  assert.equal(page.tab.state.open?.apart, null);
  assert.equal(page.isSynced('a.dng'), true);
});

test('two devices that edited apart keep the steps of both', async () => {
  const page = await edited(phone, 0.5);
  const other = await edited(computer);
  await phone.wait(1000);
  await computer.wait(9000);
  cloud.isOnline = false;
  await page.edit(1);
  await other.edit(-1);
  await other.edit(-2);
  cloud.isOnline = true;
  await page.return();
  await other.return();
  const all = ['打開照片', '曝光 0.5', '曝光 1', '曝光 -1', '曝光 -2'];
  assert.deepEqual(inCloud(), all);
  // The computer was the last one, so its picture stays.
  assert.deepEqual(other.steps, all);
  assert.equal(other.tab.params.exposure, -2);
  assert.equal(other.tab.state.open?.apart?.kind, 'phone');
  assert.equal(other.isSynced('a.dng'), true);

  await page.return();
  assert.deepEqual(page.steps, all);
  assert.equal(page.tab.params.exposure, -2);
  assert.equal(page.isSynced('a.dng'), true);
  // Nothing goes back and forth.
  const sent = cloud.count(PUT);
  await page.return();
  await other.return();
  assert.equal(cloud.count(PUT), sent);
});

test('steps apart that meet while the photo is closed are told about when it is opened', async () => {
  const page = await edited(phone, 0.5);
  await page.leave();
  const other = await edited(computer);
  cloud.isOnline = false;
  await page.open('a.dng');
  await page.edit(1);
  await page.leave();
  cloud.isOnline = true;
  await other.edit(-1);
  await page.return();
  assert.equal(inCloud().length, 4);
  assert.deepEqual(new Set(inCloud()), new Set(['打開照片', '曝光 0.5', '曝光 1', '曝光 -1']));
  await page.open('a.dng');
  assert.equal(page.tab.state.open?.apart?.kind, 'computer');
  // Only once.
  await page.leave();
  await page.open('a.dng');
  assert.equal(page.tab.state.open?.apart, null);
});

test('steps of another device do not come in the middle of a drag', async () => {
  const page = await edited(phone, 0.5);
  const other = await edited(computer, -1);
  const { editor } = page.tab;
  await phone.wait(1000);
  editor.setParams({ ...page.tab.params, exposure: 0.7 });
  await page.return();
  assert.equal(page.tab.params.exposure, 0.7);
  assert.equal(page.steps.length, 2);
  editor.commit('曝光 0.7');
  await settled();
  assert.deepEqual(page.steps, ['打開照片', '曝光 0.5', '曝光 -1', '曝光 0.7']);
  assert.equal(page.tab.params.exposure, 0.7);
  assert.equal(page.isSynced('a.dng'), true);
  await other.return();
  assert.deepEqual(other.steps, page.steps);
});

test('without a step apart, the photo just goes on where the other device was', async () => {
  const page = await edited(phone, 0.5);
  await edited(computer, 1);
  await page.return();
  assert.deepEqual(page.steps, ['打開照片', '曝光 0.5', '曝光 1']);
  assert.equal(page.tab.params.exposure, 1);
  assert.equal(page.tab.state.open?.apart, null);
});

test('a request without an answer shows up in the records', async () => {
  const page = await edited(phone, 0.5);
  page.records.length = 0;
  const lost = Promise.withResolvers<Response>();
  const operations: (string | null)[] = [];
  cloud.override(
    PUT,
    (init) => {
      operations.push(new Headers(init.headers).get('x-operation'));
      return lost.promise;
    },
    1,
  );
  await page.edit(1);
  await phone.wait(29_000);
  assert.deepEqual(
    page.records.map(({ is }) => is),
    ['start'],
  );
  await phone.wait(1000);
  const [start, ...stuck] = page.records;
  const photo = hashOf('a.dng').slice(0, 8);
  assert.ok(start && 'operation' in start);
  const { operation } = start;
  assert.deepEqual(start, { is: 'start', work: 'sync', operation, photo, attempt: 1 });
  // The Worker writes the same into its own record.
  assert.deepEqual(operations, [operation]);
  assert.deepEqual(new Set(stuck.map(({ is }) => is)), new Set(['stuck', 'waits']));
  assert.equal(stuck.length, 2);
  assert.deepEqual(
    stuck.find(({ is }) => is === 'stuck'),
    { is: 'stuck', work: 'sync', operation, photo, step: 'request', ms: 30_000 },
  );
  assert.deepEqual(
    stuck.find(({ is }) => is === 'waits'),
    { is: 'waits', photos: 1, ms: 30_000, leads: true, runs: true },
  );

  await phone.wait(5000);
  lost.resolve(refusal('DATABASE_BUSY', 503));
  await settled();
  const end = page.records.findLast(({ is }) => is === 'end');
  assert.deepEqual(end, {
    ...{ is: 'end', work: 'sync', operation, photo, attempt: 1, result: 'failed' },
    ...{ code: 'DATABASE_BUSY', step: 'request', ms: 35_000 },
    ...{ slowest: 'request', slowestMs: 35_000 },
  });
  await phone.wait(5000);
  const last = page.records.findLast((record) => record.is === 'end' && record.work === 'sync');
  assert.ok(last?.is === 'end' && last.result === 'done' && last.attempt === 2);
});

test('steps that nobody sends show up as well', async () => {
  const page = await edited(phone, 0.5);
  await phone.wait(10_000);
  page.records.length = 0;
  // Another tab has the lock and does nothing with it.
  phone.lead({ page, work: () => {}, onLost: () => {} })();
  await page.edit(1);
  await phone.wait(60_000);
  assert.deepEqual(page.records, [
    { is: 'waits', photos: 1, ms: 30_000, leads: false, runs: false },
  ]);
});

test('steps that wait are noticed again after others turned out to be none of the library', async () => {
  const page = await edited(phone, 0.5);
  await phone.wait(10_000);
  phone.lead({ page, work: () => {}, onLost: () => {} })();
  page.records.length = 0;
  await page.edit(1);
  page.status.set({ problems: new Map([[hashOf('a.dng'), 'FILE_UNKNOWN']]) });
  await phone.wait(60_000);
  assert.deepEqual(page.records, []);
  page.status.set({ problems: new Map() });
  await page.edit(1.5);
  await phone.wait(60_000);
  assert.equal(page.records.length, 1);
});

test('hours without a network do not push out what happened before', async () => {
  const page = await edited(phone, 0.5);
  await phone.wait(10_000);
  page.records.length = 0;
  cloud.isOnline = false;
  await page.edit(1);
  await phone.wait(3 * 60 * 60_000);
  assert.ok(page.records.length < 50, `${page.records.length} records`);
  cloud.isOnline = true;
  await phone.wait(60_000);
  const last = page.records.findLast((record) => 'work' in record && record.work === 'sync');
  assert.ok(last?.is === 'end' && last.result === 'done');
  assert.ok((last.attempt ?? 0) > 100);
});

test('nothing is written down when there is nothing to send', async () => {
  const page = await edited(phone, 0.5);
  // The picture for the library comes a bit later.
  await phone.wait(10_000);
  page.records.length = 0;
  await phone.wait(10 * 60_000);
  assert.deepEqual(page.records, []);
});

test('one tab sends for all of them', async () => {
  const first = await phone.visit();
  const second = await edited(phone, 0.5);
  assert.equal(cloud.count(PUT), 1);
  assert.equal(second.isSynced('a.dng'), true);
  assert.equal(first.isSynced('a.dng'), true);
  // The photo is open in the other tab, which has to put the steps together.
  await edited(computer, 1);
  await phone.wait(1000);
  await second.edit(2);
  await phone.wait(10_000);
  assert.deepEqual(second.steps, ['打開照片', '曝光 0.5', '曝光 1', '曝光 2']);
  assert.deepEqual(inCloud(), second.steps);
  first.tab.close();
  await second.edit(3);
  assert.equal(second.isSynced('a.dng'), true);
});

test('a photo that the library does not have holds up no other', async () => {
  addToLibrary(cloud, 'b.dng');
  const page = await phone.visit();
  await page.open('unknown.dng');
  await page.edit(1);
  assert.equal(page.problem('unknown.dng'), 'FILE_UNKNOWN');
  assert.equal(countUnsynced(page.status.get()), 0);
  await page.open('b.dng');
  await page.edit(1);
  assert.equal(page.isSynced('b.dng'), true);
  // The import adds it later.
  addToLibrary(cloud, 'unknown.dng');
  await phone.wait(20_000);
  assert.equal(page.isSynced('unknown.dng'), true);
  assert.equal(page.problem('unknown.dng'), null);
});

test('a photo that nobody has edited can be missing in the library too', async () => {
  let page = await phone.visit();
  await page.open('unknown.dng');
  await page.leave();
  page.tab.close();
  page = await phone.visit();
  assert.equal(page.problem('unknown.dng'), 'FILE_UNKNOWN');
  // Someone has imported it. Nobody waits for the next try.
  addToLibrary(cloud, 'unknown.dng');
  page.syncer.lookAgain();
  await settled();
  assert.equal(page.problem('unknown.dng'), null);
});

test('steps of a newer version are neither shown nor replaced', async () => {
  const page = await edited(phone, 0.5);
  await edited(computer, 1);
  const edits = cloud.edits.get(hashOf('a.dng'));
  for (const step of edits?.contents.values() ?? []) Object.assign(step, { stars: 5 });
  await page.edit(2);
  await phone.wait(60_000);
  assert.equal(page.problem('a.dng'), 'EDITS_TOO_NEW');
  assert.equal(cloud.edits.get(hashOf('a.dng'))?.write, edits?.write);
  await page.leave();
  const opened = await page.open('a.dng', true);
  assert.equal(opened.ok ? null : opened.error.code, 'EDITS_TOO_NEW');
});

test('nobody begins without the steps that are known to be in the cloud', async () => {
  await edited(phone, 0.5);
  const page = await computer.visit();
  cloud.isOnline = false;
  const opened = await page.open('a.dng', true);
  assert.equal(opened.ok ? null : opened.error.code, 'OFFLINE');
  // What was here before can be opened, although the answer takes forever.
  cloud.isOnline = true;
  await page.open('a.dng', true);
  await page.leave();
  cloud.override(/^GET .*edits/, () => new Promise(() => {}));
  await page.open('a.dng', true);
  await computer.wait(4000);
  await settled();
  assert.deepEqual(page.steps, ['打開照片', '曝光 0.5']);
});

test('steps from before the sync are sent as well', async () => {
  const page = await edited(phone, 0.5, 1);
  page.tab.close();
  cloud.edits.clear();
  // As the version before has stored them.
  const stored = phone.photo('a.dng');
  const { sync: _, current: __, ...photo } = stored.photo;
  const history = stored.history as { steps: { name: string; params: object }[] };
  const steps = history.steps.map(({ name, params }) => ({ name, params }));
  phone.stored.set(photo.id, { ...stored, photo, history: { steps, current: 1 } });

  const next = await phone.visit();
  assert.deepEqual(inCloud(), ['打開照片', '曝光 0.5', '曝光 1']);
  assert.equal(next.isSynced('a.dng'), true);
  await next.open('a.dng', true);
  assert.equal(next.tab.params.exposure, 0.5);
  assert.equal(next.tab.state.open?.apart, null);
});

test('after an older copy of the database came back, everything is sent again', async () => {
  const page = await edited(phone, 0.5, 1);
  cloud.edits.clear();
  cloud.libraryId = 'restored';
  await page.edit(2);
  await phone.wait(5000);
  assert.deepEqual(inCloud(), ['打開照片', '曝光 0.5', '曝光 1', '曝光 2']);
  assert.equal(page.isSynced('a.dng'), true);
});

test('a step that was undone after a lost answer does not come back', async () => {
  const page = await edited(phone, 0.5);
  const lose = async (init: RequestInit) => {
    await cloud.fetch(`/api/files/${hashOf('a.dng')}/edits`, { ...init, method: 'PUT' });
    throw new TypeError('Failed to fetch');
  };
  cloud.override(PUT, lose, 1);
  await page.edit(1);
  page.tab.editor.goToStep(1);
  await page.edit(2);
  await page.return();
  assert.deepEqual(page.steps, ['打開照片', '曝光 0.5', '曝光 2']);
  assert.deepEqual(inCloud(), page.steps);
  assert.equal(page.isSynced('a.dng'), true);
});

for (const isOpen of [true, false]) {
  test(`the last edit wins, not the last merge, with the photo ${isOpen ? 'open' : 'closed'}`, async () => {
    const page = await edited(phone);
    const other = await edited(computer);
    cloud.isOnline = false;
    await phone.wait(1000);
    await page.edit(1);
    if (!isOpen) await page.leave();
    await computer.wait(2000);
    cloud.isOnline = true;
    await other.edit(-1);
    cloud.isOnline = false;
    await computer.wait(1000);
    await other.edit(-2);
    cloud.isOnline = true;
    // Much later, the first one puts them together.
    await phone.wait(60_000);
    await page.return();
    await computer.wait(120_000);
    await other.return();
    assert.deepEqual(other.steps, ['打開照片', '曝光 1', '曝光 -1', '曝光 -2']);
    assert.equal(other.tab.params.exposure, -2);
    assert.deepEqual(inCloud(), other.steps);
  });
}

test('a long drag in one photo does not hold up the others', async () => {
  addToLibrary(cloud, 'b.dng');
  const page = await phone.visit();
  await page.open('b.dng');
  await page.edit(1);
  await page.leave();
  await page.open('a.dng');
  await page.edit(0.5);
  await edited(computer, -1);
  // Both wait: one for its photo, the other one for the end of the drag.
  cloud.isOnline = false;
  await page.edit(0.6);
  const { editor } = page.tab;
  editor.setParams({ ...page.tab.params, exposure: 0.7 });
  const stored = phone.photo('b.dng');
  phone.stored.set(stored.photo.id, { ...stored, photo: { ...stored.photo, editedAt: 1 } });
  cloud.isOnline = true;
  await page.return();
  await phone.wait(5000);
  assert.equal(page.isSynced('b.dng'), true);
  assert.equal(page.isSynced('a.dng'), false);
  editor.commit('曝光 0.7');
  await phone.wait(60_000);
  assert.equal(page.isSynced('a.dng'), true);
  assert.equal(page.tab.params.exposure, 0.7);
});
