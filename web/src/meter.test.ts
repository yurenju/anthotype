import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UpdateMeter } from './meter.ts';

test('measures one drag', () => {
  const meter = new UpdateMeter();
  assert.equal(meter.rate, null);
  // 20 ms apart is 50 per second, with one slow update.
  for (const now of [1000, 1020, 1040, 1060, 1160]) meter.record(now);
  assert.deepEqual(meter.rate, { updates: 5, perSecond: 25, longestGapMs: 100 });
});

test('a pause starts a new drag', () => {
  const meter = new UpdateMeter();
  for (const now of [0, 100, 5000, 5020, 5040]) meter.record(now);
  assert.deepEqual(meter.rate, { updates: 3, perSecond: 50, longestGapMs: 20 });
});

test('a continuous meter counts the pause as a stall', () => {
  const meter = new UpdateMeter(true);
  for (const now of [0, 1000, 2000]) meter.record(now);
  assert.deepEqual(meter.rate, { updates: 3, perSecond: 1, longestGapMs: 1000 });
});
