import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flagAt, gestureFor, resist, swipeTo } from './swipe.ts';

const both = { width: 400, hasPrevious: true, hasNext: true };

test('a slow swipe has to reach a quarter of the screen', () => {
  assert.equal(swipeTo({ ...both, dx: -90, speed: 0 }), 0);
  assert.equal(swipeTo({ ...both, dx: -110, speed: 0 }), 1);
  assert.equal(swipeTo({ ...both, dx: 110, speed: 0 }), -1);
});

test('a quick swipe may be short, and going back at the end cancels it', () => {
  assert.equal(swipeTo({ ...both, dx: -30, speed: -0.8 }), 1);
  assert.equal(swipeTo({ ...both, dx: 30, speed: 0.8 }), -1);
  assert.equal(swipeTo({ ...both, dx: -200, speed: 0.8 }), 0);
});

test('nothing comes before the first or after the last photo', () => {
  assert.equal(swipeTo({ ...both, hasNext: false, dx: -300, speed: -1 }), 0);
  assert.equal(swipeTo({ ...both, hasPrevious: false, dx: 300, speed: 1 }), 0);
  // It follows the finger there too, but only a little.
  assert.equal(resist({ ...both, hasNext: false, dx: -90 }), -30);
  assert.equal(resist({ ...both, hasNext: false, dx: 90 }), 90);
  assert.equal(resist({ ...both, hasPrevious: false, dx: 90 }), 30);
});

test('the first direction says what a finger does', () => {
  const finger = { dx: 0, dy: 0, isZoomed: false, isMouse: false };
  assert.equal(gestureFor({ ...finger, dx: -12, dy: 5 }), 'swipe');
  assert.equal(gestureFor({ ...finger, dx: 5, dy: 12 }), 'flag');
  assert.equal(gestureFor({ ...finger, dx: 5, dy: -12 }), 'flag');
  // A large photo has to stay movable in every direction.
  assert.equal(gestureFor({ ...finger, dy: 12, isZoomed: true }), 'pan');
  assert.equal(gestureFor({ ...finger, dy: 12, isMouse: true }), null);
});

test('a finger goes from row to row, and stops at the ends', () => {
  // Down from the middle, then back up to where it began.
  assert.deepEqual(
    [10, 39, 40, 95, 96, 500, 20, 0].map((dy) => flagAt(0, dy)),
    [0, 0, -1, -1, -1, -1, 0, 0],
  );
  // Keep is at the top, so there is nothing above it.
  assert.deepEqual(
    [-200, 0, 39, 40, 95, 96, 500].map((dy) => flagAt(1, dy)),
    [1, 1, 1, 0, 0, -1, -1],
  );
  assert.deepEqual(
    [200, -39, -40, -96].map((dy) => flagAt(-1, dy)),
    [-1, -1, 0, 1],
  );
});
