import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import { AppError } from '../../../shared/errors.ts';
import { FakeClock } from '../testing/clock.ts';
import { type Begin, createBegin } from './operation.ts';

let events: DiagnosticEvent[];
let clock: FakeClock;
let begin: Begin;
beforeEach(() => {
  events = [];
  clock = new FakeClock(0);
  begin = createBegin((event) => events.push(event), clock);
});
function goTo(time: number): void {
  while (clock.advance(time));
  clock.goTo(time);
}
const kinds = () => events.map(({ is }) => is);

test('the end says how it went and what took the longest', () => {
  const operation = begin('sync', { hash: 'ab12cd34ef', attempt: 3 });
  operation.step('pull');
  goTo(2000);
  operation.step('request');
  goTo(2500);
  operation.end('done');
  const common = { work: 'sync', operation: operation.id, photo: 'ab12cd34', attempt: 3 };
  assert.deepEqual(events, [
    { is: 'start', ...common },
    { is: 'end', ...common, result: 'done', ms: 2500, slowest: 'pull', slowestMs: 2000 },
  ]);
});

test('a failure has its code and step, but not its message', () => {
  const operation = begin('sync');
  operation.step('request');
  operation.fail(new AppError({ code: 'OFFLINE', stage: 'api', message: 'IMG_0001.JPG' }));
  const end = events.at(-1);
  assert.ok(end?.is === 'end');
  assert.deepEqual([end.result, end.code, end.step], ['failed', 'OFFLINE', 'request']);
  assert.doesNotMatch(JSON.stringify(events), /IMG/);
});

test('without anything new for 30 seconds it is stuck, once, until it moves', () => {
  const operation = begin('sync');
  goTo(20_000);
  operation.step('request');
  goTo(49_000);
  assert.deepEqual(kinds(), ['start']);
  goTo(300_000);
  assert.deepEqual(kinds(), ['start', 'stuck']);
  const [, stuck] = events;
  assert.ok(stuck?.is === 'stuck');
  assert.deepEqual([stuck.step, stuck.ms], ['request', 30_000]);
  operation.step('device');
  const moved = events.at(-1);
  assert.ok(moved?.is === 'moved');
  assert.deepEqual([moved.step, moved.ms], ['request', 280_000]);
  goTo(330_000);
  assert.deepEqual(kinds(), ['start', 'stuck', 'moved', 'stuck']);
});

test('sending a large piece takes longer, and that is not stuck', () => {
  const operation = begin('upload');
  operation.step('original');
  operation.touch(8_000_000);
  goTo(150_000);
  assert.deepEqual(kinds(), ['start']);
  goTo(160_000);
  assert.deepEqual(kinds(), ['start', 'stuck']);
  // What comes after it is small again.
  operation.step('preview');
  goTo(190_000);
  assert.deepEqual(kinds(), ['start', 'stuck', 'moved', 'stuck']);
});

test('tries that go on for days leave few records, but the one that works is there', () => {
  const offline = new AppError({ code: 'OFFLINE', stage: 'api', message: '' });
  for (let attempt = 1; attempt <= 1440; attempt++) begin('sync', { attempt }).fail(offline);
  assert.ok(events.length < 40, `${events.length} records`);
  events = [];
  begin('sync', { attempt: 1441 }).end('done');
  assert.deepEqual(kinds(), ['end']);
  // One of them gets stuck.
  events = [];
  begin('sync', { attempt: 1441 });
  goTo(30_000);
  assert.deepEqual(kinds(), ['stuck']);
});

test('what is usually quick only leaves a record when it was slow, stuck or has failed', () => {
  begin('preview', { slowMs: 2000 }).end('done');
  begin('preview', { slowMs: 2000 }).end('cancelled');
  assert.deepEqual(kinds(), []);
  begin('preview', { slowMs: 2000 }).fail(
    new AppError({ code: 'STORAGE_FAILED', stage: 'preview', message: '' }),
  );
  assert.deepEqual(kinds(), ['end']);
  events = [];
  const slow = begin('preview', { slowMs: 2000 });
  goTo(2000);
  slow.end('done');
  assert.deepEqual(kinds(), ['end']);
  events = [];
  begin('preview', { slowMs: 2000 });
  goTo(32_000);
  assert.deepEqual(kinds(), ['stuck']);
});

test('nothing comes after the end', () => {
  const operation = begin('sync');
  operation.end('cancelled');
  operation.end('done');
  operation.step('request');
  goTo(60_000);
  assert.deepEqual(kinds(), ['start', 'end']);
});

test('a long step is not stuck as long as something arrives', () => {
  const operation = begin('upload', { bytes: 5000 });
  operation.step('original');
  for (const time of [20_000, 40_000, 60_000]) {
    goTo(time);
    operation.touch();
  }
  goTo(89_000);
  assert.deepEqual(kinds(), ['start']);
  goTo(95_000);
  const stuck = events.at(-1);
  assert.ok(stuck?.is === 'stuck');
  assert.deepEqual([stuck.step, stuck.ms], ['original', 30_000]);
  operation.touch();
  operation.touch();
  operation.end('done', { missed: 1 });
  assert.deepEqual(kinds(), ['start', 'stuck', 'moved', 'end']);
  const [start] = events;
  assert.ok(start?.is === 'start');
  assert.equal(start.bytes, 5000);
  const end = events.at(-1);
  assert.ok(end?.is === 'end');
  assert.deepEqual([end.missed, end.slowest, end.slowestMs], [1, 'original', 95_000]);
});
