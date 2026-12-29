import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  choose,
  type CloudflareEvent,
  createQuery,
  describe,
  group,
  readEvents,
  readTime,
} from './diagnostics-query.ts';

const NOON = Date.UTC(2026, 11, 28, 12);
let count = 0;
const logged = (source: object | string, timestamp = NOON): CloudflareEvent => ({
  ...{ source, timestamp },
  $metadata: { id: `event-${++count}` },
});
/** Of a device whose clock is an hour ahead. */
const onDevice = (id: string, seconds: number, more: object = {}, on = 'phone') =>
  logged({
    ...{ anthotype: 'device', is: 'start', device: on === 'phone' ? 'aaaaaaaa' : 'bbbbbbbb', on },
    ...{ id, at: NOON + 3_600_000 + seconds * 1000, commit: 'abc1234' },
    ...{ sentAt: NOON + 3_600_000 + 600_000, receivedAt: NOON + 600_000, ...more },
  });
const request = (seconds: number, more: object = {}) =>
  logged({
    ...{ anthotype: 'request', at: NOON + seconds * 1000, method: 'PUT', status: 200, ms: 5 },
    ...{ route: '/api/files/:hash/edits', device: 'aaaaaaaa', on: 'phone', commit: 'abc1234' },
    ...more,
  });
const all = { from: 0, to: Infinity };

test('times are relative, or have a zone', () => {
  assert.equal(readTime('90m', NOON), NOON - 90 * 60_000);
  assert.equal(readTime('2d', NOON), NOON - 48 * 3_600_000);
  assert.equal(readTime('2026-12-28T20:00+08:00', NOON), NOON);
  assert.equal(readTime('2026-12-28T12:00:00Z', NOON), NOON);
  for (const text of ['2026-12-28T20:00', 'yesterday', '', '5']) {
    assert.equal(readTime(text, NOON), null, text);
  }
});

test('without being asked, it leaves out what Cloudflare writes itself', () => {
  const time = { from: NOON, to: NOON + 0.5 };
  const { parameters, timeframe, offset } = createQuery(time, null);
  assert.deepEqual(parameters.filters, [{ key: 'anthotype', operation: 'exists', type: 'string' }]);
  assert.deepEqual([timeframe, offset], [{ from: NOON, to: NOON + 1 }, undefined]);
  const everything = createQuery(time, 'photos', 'event-1');
  assert.equal(everything.parameters.filters[0]?.value, 'photos');
  assert.equal(everything.offset, 'event-1');
});

test('a wrong clock of a device is put right, and all is in order', () => {
  const entries = readEvents([request(3), onDevice('p-2', 5), onDevice('p-1', 1)]);
  assert.deepEqual(
    entries.map(({ time }) => time - NOON),
    [1000, 3000, 5000],
  );
});

test('what a device has sent twice is there once, and texts work as well', () => {
  const [once, again] = [onDevice('p-1', 1), onDevice('p-1', 1, { receivedAt: NOON + 660_000 })];
  const text = logged(JSON.stringify(request(9).source));
  assert.equal(readEvents([once, again, text]).length, 2);
});

test('only the time and the device that someone has asked for', () => {
  const entries = readEvents([
    onDevice('p-1', 1),
    onDevice('p-2', 100),
    onDevice('c-1', 2, {}, 'computer'),
    request(3),
    logged('GET /', NOON + 4000),
  ]);
  const count = (more: object) => choose(entries, { ...all, ...more }).length;
  assert.equal(count({}), 5);
  assert.equal(count({ from: NOON + 1500, to: NOON + 50_000 }), 3);
  // The line of Cloudflare may be from any device.
  assert.equal(count({ device: 'phone' }), 4);
  assert.equal(count({ device: 'bbbbbbbb' }), 2);
});

test('an operation stays together with the requests of it', () => {
  const entries = readEvents([
    onDevice('p-1', 1, { operation: '11111111' }),
    onDevice('p-2', 2, { operation: '22222222' }),
    request(3, { operation: '11111111' }),
    onDevice('p-3', 4, { is: 'waits' }),
    onDevice('p-4', 5, { operation: '22222222' }),
  ]);
  const seconds = group(entries).map((some) => some.map(({ time }) => (time - NOON) / 1000));
  assert.deepEqual(seconds, [[1, 3], [2, 5], [4]]);
});

test('a line says when, who and what', () => {
  const [start, put, raw] = readEvents([
    onDevice('p-1', 1.25, { work: 'sync', operation: '11111111' }),
    request(3),
    { ...logged({}, NOON + 9000), $metadata: { id: 'x', trigger: 'GET /', statusCode: 404 } },
  ]);
  assert.ok(start && put && raw);
  assert.equal(
    describe(start, 'Asia/Taipei'),
    '2026-12-28 20:00:01.250  phone aaaaaaaa  start  commit=abc1234 work=sync operation=11111111',
  );
  assert.equal(
    describe(put, 'UTC'),
    '2026-12-28 12:00:03.000  server for phone aaaaaaaa  PUT /api/files/:hash/edits 200  ms=5 commit=abc1234',
  );
  assert.equal(describe(raw, 'UTC'), '2026-12-28 12:00:09.000  cloudflare  GET / 404');
});

test('a line of the schedule has all that it knows, and belongs to every device', () => {
  const entries = readEvents([
    logged({
      ...{ anthotype: 'schedule', work: 'expire', at: NOON, ms: 40, result: 'failed' },
      ...{ code: 'internal', step: 'erase', marked: 20, photos: 0, commit: 'abc1234' },
    }),
  ]);
  assert.deepEqual(choose(entries, { ...all, device: 'phone' }), entries);
  assert.match(
    describe(entries[0] ?? assert.fail(), 'UTC'),
    /  server  schedule  work=expire ms=40 result=failed code=internal step=erase marked=20 photos=0 commit=abc1234$/,
  );
});
