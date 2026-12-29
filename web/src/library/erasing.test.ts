// Deleting for good, as far as the page does it. What happens in the cloud is
// tested in worker/tests/erase.test.ts.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import {
  type ErasedPhotos,
  type ErasePhotos,
  MAX_PHOTOS_PER_UPDATE,
} from '../../../shared/library.ts';
import { cloud as login, tryApi, trySend } from '../cloud/api.ts';
import { createBegin } from '../diagnostics/operation.ts';
import { FakeCloud, refusal } from '../import/testing/cloud.ts';
import { settle } from '../outbox/testing/devices.ts';
import { FakeClock } from '../testing/clock.ts';
import { Erasing } from './erasing.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let cloud: FakeCloud;
let clock: FakeClock;
let erasing: Erasing;
let records: DiagnosticEvent[];
/** What the cloud was asked to erase. */
let asked: string[][];
/** What it says to each request that goes on. The last one stays. */
let answers: ErasedPhotos[];
let steps: string[];
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  cloud = new FakeCloud();
  clock = new FakeClock(0);
  Object.assign(globalThis, { window: globalThis, fetch: cloud.fetch });
  login.set({ state: 'logged-in', expired: false });
  [records, asked, steps] = [[], [], []];
  answers = [{ erased: 0, left: 0 }];
  cloud.override(/trash\/erase$/, ({ body }) => {
    steps.push('begin');
    const { photos } = JSON.parse(body as string) as ErasePhotos;
    asked.push(photos);
    return Response.json({ refused: photos.filter((id) => id.startsWith('unsent')) });
  });
  cloud.override(/continue$/, () => {
    steps.push('continue');
    return Response.json(answers.length > 1 ? answers.shift() : answers[0]);
  });
  erasing = new Erasing({
    ...{ tryApi, send: trySend, clock, begin: createBegin((event) => records.push(event), clock) },
    whenSent: async () => void steps.push('sent'),
    onBegun: async (ids) => void steps.push(`begun ${ids.length}`),
  });
});
async function pass(ms: number): Promise<void> {
  const until = clock.now() + ms;
  await settle();
  while (clock.advance(until)) await settle();
  clock.goTo(until);
}
const count = () => cloud.count(/continue$/);

test('asks for exactly these photos, and then until all of them are gone', async () => {
  answers = [
    { erased: 2, left: 1 },
    { erased: 1, left: 0 },
  ];
  assert.deepEqual(await erasing.tryErase(['a', 'b', 'c']), {
    ok: true,
    value: { erased: 3, refused: 0 },
  });
  await pass(SECOND);
  assert.deepEqual(asked, [['a', 'b', 'c']]);
  // What was said about them has to be there first.
  assert.deepEqual(steps, ['sent', 'begin', 'begun 3', 'continue', 'continue']);
  assert.deepEqual(
    records
      .filter(({ is }) => is === 'end')
      .map((record) => [
        'work' in record && record.work,
        'result' in record && record.result,
        'photos' in record && record.photos,
      ]),
    [
      ['erase', 'done', 3],
      ['erase-files', 'done', 3],
    ],
  );
});

test('says how many are not in the trash of the cloud, and leaves them alone', async () => {
  const erased = await erasing.tryErase(['a', 'unsent 1', 'unsent 2']);
  assert.deepEqual(erased, { ok: true, value: { erased: 1, refused: 2 } });
  assert.ok(steps.includes('begun 1'));
});

test('thousands of photos are several requests', async () => {
  const ids = Array.from({ length: MAX_PHOTOS_PER_UPDATE + 5 }, (_, index) => `${index}`);
  assert.ok((await erasing.tryErase(ids)).ok);
  assert.deepEqual(
    asked.map(({ length }) => length),
    [MAX_PHOTOS_PER_UPDATE, 5],
  );
  assert.deepEqual(asked.flat(), ids);
});

test('without an answer, it says why, and goes on with what has begun', async () => {
  const ids = Array.from({ length: MAX_PHOTOS_PER_UPDATE + 5 }, (_, index) => `${index}`);
  cloud.override(/erase$/, () => refusal('DATABASE_FAILED', 503), 1);
  const nothing = await erasing.tryErase(ids);
  assert.equal(!nothing.ok && nothing.error.code, 'DATABASE_FAILED');
  assert.deepEqual([asked.length, count()], [0, 0]);

  cloud.override(/trash\/erase$/, () => refusal('DATABASE_FAILED', 503), 1);
  cloud.override(/trash\/erase$/, () => Response.json({ refused: [] }), 1);
  const some = await erasing.tryErase(ids);
  await settle();
  assert.equal(some.ok, false);
  assert.ok(steps.includes(`begun ${MAX_PHOTOS_PER_UPDATE}`));
  assert.equal(count(), 1);
});

test('while another request works on the last ones, it waits for it', async () => {
  answers = [
    { erased: 0, left: 3 },
    { erased: 0, left: 3 },
    { erased: 3, left: 0 },
  ];
  await erasing.goOn();
  await pass(30 * SECOND);
  assert.equal(count(), 1);
  await pass(3 * MINUTE);
  assert.equal(count(), 3);
  await pass(60 * MINUTE);
  assert.equal(count(), 3);
});

test('after a failure it waits longer and longer, and goes on when someone is back', async () => {
  const stop = cloud.override(/continue$/, () => refusal('STORAGE_FAILED', 503));
  await erasing.goOn();
  await pass(10 * MINUTE);
  const before = count();
  assert.ok(before >= 5 && before <= 12, `${before}`);
  stop();
  answers = [{ erased: 1, left: 0 }];
  await erasing.goOn();
  await pass(60 * MINUTE);
  assert.equal(count(), before + 1);
});

test('without a login, it does not try again by itself', async () => {
  cloud.override(/continue$/, () => refusal('LOGIN_REQUIRED', 401));
  await erasing.goOn();
  await pass(60 * MINUTE);
  assert.equal(count(), 1);
});

test('only one at a time, and nothing to do leaves no record', async () => {
  await Promise.all([erasing.goOn(), erasing.goOn()]);
  await pass(MINUTE);
  assert.equal(count(), 1);
  assert.deepEqual(records, []);
});

test('photos that begin while the last ones are finished are not forgotten', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  cloud.override(
    /continue$/,
    async () => {
      await promise;
      return Response.json({ erased: 0, left: 0 });
    },
    1,
  );
  void erasing.goOn();
  await settle();
  assert.ok((await erasing.tryErase(['a'])).ok);
  resolve();
  await settle();
  assert.equal(count(), 2);
});
