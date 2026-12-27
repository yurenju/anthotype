import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resist, swipeTo } from './swipe.ts';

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
