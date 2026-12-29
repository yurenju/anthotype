import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { FakeClock } from '../testing/clock.ts';
import { LongPress } from './long-press.ts';

const finger = { pointerType: 'touch', clientX: 100, clientY: 100 };
const mouse = { ...finger, pointerType: 'mouse' };

let clock: FakeClock;
let times: number;
let press: LongPress;
beforeEach(() => {
  clock = new FakeClock(0);
  times = 0;
  press = new LongPress(() => times++, clock);
});

test('holding a finger counts once, and the click after it does not', () => {
  press.down(finger, true);
  clock.advance(1000);
  assert.equal(times, 1);
  press.cancel();
  assert.equal(press.wasLong({ detail: 1 }), true);
  // The next one is a click again.
  press.down(finger, true);
  press.cancel();
  clock.advance(1000);
  assert.equal(press.wasLong({ detail: 1 }), false);
  assert.equal(times, 1);
});

test('without a click after it, the next one still counts', () => {
  press.down(finger, true);
  clock.advance(1000);
  press.cancel();
  press.down(finger, true);
  assert.equal(press.wasLong({ detail: 1 }), false);
});

test('a keyboard is not ignored after it', () => {
  press.down(finger, true);
  clock.advance(1000);
  assert.equal(press.wasLong({ detail: 0 }), false);
});

test('a slow tap is a click where holding does nothing', () => {
  press.down(finger, false);
  clock.advance(1000);
  assert.equal(press.wasLong({ detail: 1 }), false);
  assert.equal(times, 0);
});

test('only a finger gets no menu of the browser', () => {
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  press.menu(event);
  press.down(mouse, true);
  press.menu(event);
  assert.equal(prevented, 0);
  press.down(finger, true);
  press.menu(event);
  assert.equal(prevented, 1);
});

test('scrolling and a mouse are no long press', () => {
  press.down(finger, true);
  press.cancel();
  press.down(mouse, true);
  assert.equal(clock.advance(1000), false);
  assert.equal(times, 0);
});

test('a finger that goes somewhere is no long press, but one that trembles is', () => {
  press.down(finger, true);
  press.move({ ...finger, clientX: 104, clientY: 95 });
  clock.advance(1000);
  assert.equal(times, 1);
  press.down(finger, true);
  press.move({ ...finger, clientY: 115 });
  press.move(finger);
  clock.advance(1000);
  assert.equal(times, 1);
});
