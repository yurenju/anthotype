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
  press.down({ pointerType: 'touch' }, true);
  clock.advance(1000);
  assert.equal(times, 1);
  press.cancel();
  assert.equal(press.wasLong({ detail: 1 }), true);
  // The next one is a click again.
  press.down({ pointerType: 'touch' }, true);
  press.cancel();
  clock.advance(1000);
  assert.equal(press.wasLong({ detail: 1 }), false);
  assert.equal(times, 1);
});

test('without a click after it, the next one still counts', () => {
  press.down({ pointerType: 'touch' }, true);
  clock.advance(1000);
  press.cancel();
  press.down({ pointerType: 'touch' }, true);
  assert.equal(press.wasLong({ detail: 1 }), false);
});

test('a keyboard is not ignored after it', () => {
  press.down({ pointerType: 'touch' }, true);
  clock.advance(1000);
  assert.equal(press.wasLong({ detail: 0 }), false);
});

test('a slow tap is a click where holding does nothing', () => {
  press.down({ pointerType: 'touch' }, false);
  clock.advance(1000);
  assert.equal(press.wasLong({ detail: 1 }), false);
  assert.equal(times, 0);
});

test('only a finger gets no menu of the browser', () => {
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  press.menu(event);
  press.down({ pointerType: 'mouse' }, true);
  press.menu(event);
  assert.equal(prevented, 0);
  press.down({ pointerType: 'touch' }, true);
  press.menu(event);
  assert.equal(prevented, 1);
});

test('scrolling and a mouse are no long press', () => {
  press.down({ pointerType: 'touch' }, true);
  press.cancel();
  press.down({ pointerType: 'mouse' }, true);
  assert.equal(clock.advance(1000), false);
  assert.equal(times, 0);
});
