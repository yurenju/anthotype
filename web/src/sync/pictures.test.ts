// How the pictures of edited photos get into the cloud, so that every device
// shows them. The devices and the cloud are made up, see testing/machine.ts.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { FakeCloud, refusal } from '../import/testing/cloud.ts';
import { file, settle } from '../testing/edit-page.ts';
import { addToLibrary, hashOf, Machine, type SyncedTab } from './testing/machine.ts';

let cloud: FakeCloud;
let phone: Machine;
let computer: Machine;
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  Object.assign(file, { problem: null, before: null });
  cloud = new FakeCloud();
  phone = new Machine(cloud, 'phone-1', 'phone');
  computer = new Machine(cloud, 'computer-1', 'computer');
  addToLibrary(cloud, 'a.dng');
});
afterEach(() => {
  for (const { tabs } of [phone, computer]) for (const { bugs } of tabs) assert.deepEqual(bugs, []);
  mock.restoreAll();
});

const SENT = /\/edits\/(preview|thumbnail|pictures)/;
/** What every device sees in the library. */
const look = () => cloud.edits.get(hashOf('a.dng'))?.look ?? null;
const shows = (exposure: number) => ({
  ...{ thumbnail: `thumbnail ${exposure}`, preview: `preview ${exposure}`, ratio: 1.5 },
});
async function edited(machine: Machine, ...steps: number[]): Promise<SyncedTab> {
  const page = await machine.visit();
  await page.open('a.dng', cloud.edits.has(hashOf('a.dng')));
  for (const step of steps) await page.edit(step);
  return page;
}
const settled = async () => {
  for (let i = 0; i < 6; i++) await settle();
};

test('the picture is sent when someone rests, long after the step', async () => {
  const page = await edited(phone, 0.5);
  await phone.wait(3000);
  assert.equal(page.isSynced('a.dng'), true);
  assert.equal(cloud.count(SENT), 0);
  await page.edit(1);
  await phone.wait(10_000);
  assert.deepEqual(look(), shows(1));
  assert.equal(cloud.count(SENT), 2, 'one preview and one thumbnail');
  assert.equal(phone.pictures.size, 0);
  assert.equal(page.arrived, 1);
});

test('when someone looks at something else, it is sent at once', async () => {
  const page = await edited(phone, 0.5);
  await page.hide();
  await settled();
  assert.deepEqual(look(), shows(0.5));
});

test('when someone leaves the photo, it is sent at once', async () => {
  const page = await edited(phone, 0.5);
  await phone.wait(2000);
  await page.leave();
  await settled();
  assert.deepEqual(look(), shows(0.5));
  await page.open('a.dng', true);
  await page.edit(1);
  await page.leave();
  await settled();
  assert.deepEqual(look(), shows(1));
});

test('a reset brings the original back at once', async () => {
  const page = await edited(phone, 0.5);
  await phone.wait(10_000);
  page.tab.editor.goToStep(0);
  await settled();
  await phone.wait(2000);
  assert.equal(look(), null);
});

test('another device does not make the picture again', async () => {
  await edited(phone, 0.5);
  await phone.wait(10_000);
  const sent = cloud.count(SENT);
  await edited(computer);
  await computer.wait(60_000);
  assert.equal(computer.drawings, 0);
  assert.equal(cloud.count(SENT), sent);
});

test('a photo that was edited before there were pictures gets one when it is opened', async () => {
  await edited(phone, 0.5);
  phone.pictures.clear();
  assert.equal(look(), null);
  await edited(computer);
  await computer.wait(10_000);
  assert.deepEqual(look(), shows(0.5));
});

test('a picture that cannot be sent holds up no step, and comes later', async () => {
  const page = await edited(phone, 0.5);
  let tries = 0;
  const stop = cloud.override(SENT, () => {
    tries++;
    return refusal('DATABASE_BUSY', 503);
  });
  await phone.wait(60 * 60_000);
  assert.ok(tries > 3 && tries < 20, `${tries} tries in an hour`);
  await page.edit(1);
  assert.equal(page.isSynced('a.dng'), true);
  assert.equal(page.status.get().trouble, null);
  stop();
  await phone.wait(31 * 60_000);
  assert.deepEqual(look(), shows(1));
});

test('a picture that the cloud never takes is not sent again and again', async () => {
  let tries = 0;
  cloud.override(SENT, () => {
    tries++;
    return refusal('REQUEST_INVALID', 400);
  });
  await edited(phone, 0.5);
  await phone.wait(60 * 60_000);
  assert.equal(tries, 1);
});

test('without a network, the next visit sends it without opening the photo', async () => {
  const page = await edited(phone, 0.5);
  cloud.isOnline = false;
  await page.edit(1);
  await phone.wait(5000);
  page.tab.close();
  cloud.isOnline = true;
  await phone.visit();
  await phone.wait(10_000);
  assert.deepEqual(look(), shows(1));
});

test('a late picture does not replace the one of a newer step', async () => {
  const page = await edited(phone, 0.5);
  await phone.wait(2000);
  assert.equal(phone.pictures.size, 1);
  page.tab.isFrozen = true;
  // Meanwhile, on the computer.
  await edited(computer, 1);
  await computer.wait(10_000);
  assert.deepEqual(look(), shows(1));
  page.tab.isFrozen = false;
  await phone.wait(60_000);
  assert.deepEqual(look(), shows(1));
});

test('one tab sends the pictures of all of them', async () => {
  const first = await phone.visit();
  const page = await edited(phone, 0.5);
  await phone.wait(10_000);
  assert.deepEqual(look(), shows(0.5));
  assert.equal(cloud.count(SENT), 2);
  assert.equal(first.arrived + page.arrived, 1);
});
