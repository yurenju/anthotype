import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Commit,
  type DiagnosticBatch,
  type DiagnosticRecord,
  describeSender,
  MAX_BATCH_SIZE,
  MAX_RECORDS,
  readBatch,
  readRecord,
  readSender,
  shorten,
  type ShortId,
} from './diagnostics.ts';

const COMMIT = 'abc1234' as Commit;
const device = 'ab12cd34' as ShortId;
const start: DiagnosticRecord = {
  ...{ id: 'ab12cd34-1', at: 1000, commit: COMMIT },
  ...{ is: 'start', work: 'sync', operation: device, photo: shorten('0123456789abcdef') },
};

test('a record keeps what is known', () => {
  assert.deepEqual(readRecord(start), start);
  assert.deepEqual(readRecord({ ...start, attempt: 2 }), { ...start, attempt: 2 });
});

test('texts do not get through, whatever field they are in', () => {
  const secret = 'IMG_0001.JPG at 25.03,121.56';
  const end = { ...start, is: 'end' };
  const names = ['work', 'operation', 'photo', 'result', 'code', 'step', 'slowest', 'ms'];
  for (const name of [...names, 'attempt', 'message', 'name', 'url', 'exposure']) {
    const read = readRecord({ ...end, [name]: secret });
    assert.ok(read, name);
    assert.doesNotMatch(JSON.stringify(read), /IMG|25\.03/, name);
  }
  for (const name of ['is', 'id', 'at', 'commit']) {
    assert.equal(readRecord({ ...end, [name]: secret }), null, name);
  }
  // Not even a number in a field that nobody knows, because it may be an adjustment.
  assert.equal('exposure' in (readRecord({ ...end, exposure: 1.5 }) ?? {}), false);
  assert.equal(readRecord({ ...start, is: 'toString' }), null);
});

test('an unknown kind of a newer page does not take the others along', () => {
  const batch = { device, on: 'phone', sentAt: 5, records: [{ ...start, is: 'newer' }, start] };
  assert.deepEqual(readBatch(batch)?.records, [start]);
});

test('what is no batch is refused', () => {
  const batch: DiagnosticBatch = { device, on: 'phone', sentAt: 5, records: [start] };
  assert.deepEqual(readBatch(batch), batch);
  const wrong = [
    null,
    [],
    { ...batch, device: 'my phone' },
    { ...batch, on: 'watch' },
    { ...batch, sentAt: '5' },
    { ...batch, records: {} },
    { ...batch, records: Array(MAX_RECORDS + 1).fill(start) },
  ];
  for (const value of wrong) assert.equal(readBatch(value), null, JSON.stringify(value));
});

test('the largest batch fits into one request', () => {
  const large = {
    ...{ id: 'ab12cd34-12345678', at: 1_798_460_000_000, commit: 'a'.repeat(40) as Commit },
    ...{ is: 'end', work: 'sync-picture', operation: device, photo: shorten('0123456789') },
    ...{ attempt: 1000, result: 'cancelled', code: 'RAW_SENSOR_UNSUPPORTED', ms: 100_000_000 },
    ...{ step: 'request', slowest: 'request', slowestMs: 100_000_000 },
  } satisfies DiagnosticRecord;
  assert.deepEqual(readRecord(large), large);
  const records = Array(MAX_RECORDS).fill(large);
  const batch = { device, on: 'computer', sentAt: large.at, records };
  assert.ok(JSON.stringify(batch).length < MAX_BATCH_SIZE);
});

test('a request says who has sent it', () => {
  const sender = { device, on: 'phone', commit: COMMIT } as const;
  assert.deepEqual(readSender(describeSender(sender)), sender);
  for (const header of [undefined, '', 'ab12cd34', 'ab12cd34 phone abc1234 IMG_0001.JPG']) {
    assert.equal(readSender(header), null);
  }
});
