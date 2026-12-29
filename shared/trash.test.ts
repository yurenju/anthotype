import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysLeft } from './trash.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 5, 15);

test('days are rounded up, so nobody loses a photo earlier than it says', () => {
  const left = (ms: number) => daysLeft(NOW + ms, NOW);
  assert.equal(left(30 * DAY), 30);
  assert.equal(left(29 * DAY + 1), 30);
  assert.equal(left(29 * DAY), 29);
  assert.equal(left(DAY + 1), 2);
  assert.equal(left(DAY), 1);
  assert.equal(left(1), 1);
  assert.equal(left(0), 0);
});

test('a clock that is wrong makes no strange numbers', () => {
  // The answer of the cloud was on its way for a moment.
  assert.equal(daysLeft(NOW + 30 * DAY + 400, NOW), 30);
  assert.equal(daysLeft(NOW, NOW - 900 * DAY), 30);
  assert.equal(daysLeft(NOW, NOW + 900 * DAY), 0);
});
