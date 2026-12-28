import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { FakeClock } from '../testing/clock.ts';
import { LongPress } from './long-press.ts';

let clock: FakeClock;
let times: number;
let press: LongPress;
beforeEach(() => {
  clock = new FakeClock(0);
  times = 0;
  press = new LongPress(() => times++, clock);
});

test('holding a finger counts once, and the click after it does not', () => {
  press.down({ pointerType: 'touch' });
  clock.advance(1000);
  assert.equal(times, 1);
  press.cancel();
  assert.equal(press.wasLong(), true);
  // The next one is a click again.
  press.down({ pointerType: 'touch' });
  press.cancel();
  clock.advance(1000);
  assert.equal(press.wasLong(), false);
  assert.equal(times, 1);
});

test('without a click after it, the next one still counts', () => {
  press.down({ pointerType: 'touch' });
  clock.advance(1000);
  press.cancel();
  press.down({ pointerType: 'touch' });
  assert.equal(press.wasLong(), false);
});

test('scrolling and a mouse are no long press', () => {
  press.down({ pointerType: 'touch' });
  press.cancel();
  press.down({ pointerType: 'mouse' });
  assert.equal(clock.advance(1000), false);
  assert.equal(times, 0);
});
