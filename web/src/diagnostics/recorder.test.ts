import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { type DiagnosticEvent, MAX_RECORDS } from '../../../shared/diagnostics.ts';
import { findTooOld, MAX_KEPT, type RecordKey, type Recorder, whoseRecords } from './recorder.ts';
import { DiagnosedDevice, settle } from './testing/device.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const event: DiagnosticEvent = { is: 'waits', photos: 1 };

let device: DiagnosedDevice;
let recorder: Recorder;
beforeEach(async () => {
  device = new DiagnosedDevice();
  recorder = device.open();
  await settle();
});

test('only a browser that has logged in, and not out again, belongs to the owner', () => {
  assert.equal(whoseRecords('logged-in', false, true, true), 'owner');
  // The login has expired, or nobody has asked the server yet.
  assert.equal(whoseRecords('login', true, true, true), 'owner');
  assert.equal(whoseRecords(null, true, true, true), 'owner');
  assert.equal(whoseRecords(null, false, true, true), 'unknown');
  // The edit page does not ask, so it was a logout or nobody has ever logged in.
  assert.equal(whoseRecords(null, false, true, false), 'stranger');
  assert.equal(whoseRecords('login', false, true, true), 'stranger');
  assert.equal(whoseRecords('setup', true, true, true), 'stranger');
  // On GitHub Pages, whatever else its address has stored.
  assert.equal(whoseRecords(null, true, false, false), 'stranger');
});

test('records go together a moment later, and then they are gone from the device', async () => {
  recorder.record(event);
  recorder.record({ ...event, photos: 2 });
  await settle();
  assert.equal(device.stored?.length, 2);
  assert.equal(device.batches.length, 0);
  await device.wait(MINUTE);
  const [batch, ...more] = device.batches;
  assert.equal(more.length, 0);
  assert.deepEqual([batch?.device, batch?.on], ['1234abcd', 'phone']);
  assert.equal((batch?.sentAt ?? 0) - (batch?.records[0]?.at ?? 0), 10_000);
  assert.deepEqual(
    batch?.records.map((record) => record.is === 'waits' && record.photos),
    [1, 2],
  );
  assert.deepEqual(device.stored, []);
});

test('a page that is left sends them at once', async () => {
  recorder.record(event);
  device.hide();
  await settle();
  assert.equal(device.logged, 1);
});

test('someone who is not logged in leaves nothing behind, but can copy it', async () => {
  device = new DiagnosedDevice();
  device.whose = 'unknown';
  recorder = device.open();
  recorder.record(event);
  await device.wait(MINUTE);
  assert.deepEqual([device.stored, device.tries], [null, 0]);
  device.whose = 'stranger';
  device.change();
  recorder.record(event);
  device.hide();
  await device.wait(MINUTE);
  assert.deepEqual([device.stored, device.tries], [null, 0]);
  assert.equal((await recorder.collect()).length, 2);
});

test('what came before the answer about the login is sent after it', async () => {
  device = new DiagnosedDevice();
  device.whose = 'unknown';
  recorder = device.open();
  recorder.record(event);
  await settle();
  device.whose = 'owner';
  device.change();
  await settle();
  assert.equal(device.logged, 1);
});

test('a logout removes what was not sent, and ends it', async () => {
  device.problem = 'OFFLINE';
  recorder.record(event);
  await device.wait(MINUTE);
  assert.equal(device.stored?.length, 1);
  device.problem = null;
  device.whose = 'stranger';
  // One more is on its way to the device.
  recorder.record(event);
  await recorder.look();
  assert.deepEqual([device.stored, (await recorder.collect()).length], [null, 0]);
  recorder.record(event);
  await device.wait(DAY);
  assert.deepEqual([device.stored, device.logged], [null, 0]);
});

test('a logout that was interrupted is finished by the next visit', async () => {
  device.problem = 'OFFLINE';
  recorder.record(event);
  await settle();
  device.whose = 'unknown';
  device.open();
  await settle();
  // It may only be the login that has expired.
  assert.equal(device.stored?.length, 1);
  device.whose = 'stranger';
  device.change();
  await settle();
  assert.equal(device.stored, null);
});

for (const problem of ['OFFLINE', 'LOGIN_REQUIRED', 'NOT_FOUND'] as const) {
  test(`records wait on the device when sending ends with ${problem}`, async () => {
    device.problem = problem;
    recorder.record(event);
    await device.wait(DAY);
    // Less and less often. 30 minutes would be 48 times.
    assert.ok(device.tries > 40 && device.tries < 60, `${device.tries} tries`);
    assert.equal(device.stored?.length, 1);
    // Also in the next visit.
    const { tries } = device;
    device.problem = null;
    device.open();
    await settle();
    assert.deepEqual([device.tries, device.logged, device.stored], [tries + 1, 1, []]);
  });
}

test('they are sent as soon as the network or the login is back', async () => {
  device.problem = 'LOGIN_REQUIRED';
  recorder.record(event);
  await device.wait(5 * 60 * MINUTE);
  device.problem = null;
  device.change();
  await settle();
  assert.equal(device.logged, 1);
});

test('a lost answer only repeats records that can be recognized', async () => {
  device.losesAnswers = true;
  recorder.record(event);
  await device.wait(11_000);
  device.losesAnswers = false;
  await device.wait(MINUTE);
  assert.equal(device.batches.length, 2);
  assert.equal(device.logged, 1);
  assert.deepEqual(device.stored, []);
});

test('many records go in several requests, the oldest first', async () => {
  device.problem = 'OFFLINE';
  for (let i = 0; i < MAX_RECORDS + 20; i++) {
    recorder.record({ ...event, photos: i });
    await device.wait(1);
  }
  device.problem = null;
  device.change();
  await settle();
  assert.deepEqual(
    device.batches.map(({ records }) => records.length),
    [MAX_RECORDS, 20],
  );
  assert.equal(device.logged, MAX_RECORDS + 20);
});

test('a batch that the server refuses does not hold up the next one', async () => {
  device.problem = 'REQUEST_INVALID';
  recorder.record(event);
  await device.wait(MINUTE);
  assert.deepEqual([device.tries, device.stored], [1, []]);
});

test('while another tab sends, this one tries again later', async () => {
  device.isBusyElsewhere = true;
  recorder.record(event);
  await device.wait(MINUTE);
  assert.equal(device.tries, 0);
  device.isBusyElsewhere = false;
  await device.wait(MINUTE);
  assert.equal(device.logged, 1);
});

test('without storage, nothing breaks, and someone can still copy them', async () => {
  device.canStore = false;
  recorder.record(event);
  await device.wait(MINUTE);
  await recorder.look();
  assert.equal((await recorder.collect()).length, 1);
});

test('records of the last week stay, but not too many', () => {
  const now = 100 * DAY;
  const at = (days: number): RecordKey => [now - days * DAY, `${days}`];
  assert.deepEqual(findTooOld([at(9), at(7.1), at(6.9), at(0)], now), [at(9), at(7.1)]);
  assert.deepEqual(findTooOld([], now), []);
  const many = Array.from({ length: MAX_KEPT + 3 }, (_, i): RecordKey => [now - 9000 + i, `${i}`]);
  assert.deepEqual(findTooOld(many, now), many.slice(0, 3));
});

test('old records are removed when the page is opened again', async () => {
  device.problem = 'OFFLINE';
  recorder.record(event);
  await device.wait(8 * DAY);
  recorder = device.open();
  recorder.record(event);
  await settle();
  assert.equal(device.stored?.length, 1);
});

test('a copy also has what an earlier page could not send, each record once', async () => {
  device.problem = 'OFFLINE';
  device.open().record({ is: 'waits', photos: 1 });
  await device.wait(MINUTE);
  const recorder = device.open();
  recorder.record({ is: 'waits', photos: 2 });
  await device.wait(MINUTE);
  const photos = (await recorder.collect()).map((record) => 'photos' in record && record.photos);
  assert.deepEqual(photos, [1, 2]);
  // The list of someone else is not theirs.
  device.whose = 'unknown';
  assert.equal((await recorder.collect()).length, 1);
});

test('a tab that never stops sending does not hold up the others forever', async () => {
  device.isBusyElsewhere = true;
  recorder.record(event);
  await device.wait(MINUTE);
  assert.equal(device.logged, 0);
  await device.wait(2 * MINUTE);
  assert.equal(device.logged, 1);
});

test('a logout during a request leaves no trace', async () => {
  const answer = Promise.withResolvers<void>();
  device.beforeAnswer = answer.promise;
  recorder.record(event);
  await device.wait(MINUTE);
  assert.equal(device.batches.length, 1);
  device.whose = 'stranger';
  await recorder.look();
  answer.resolve();
  await settle();
  assert.equal(device.stored, null);
});
