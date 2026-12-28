import './testing/browser.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wavingParams } from './soak.ts';

test('the long test moves the white balance that fits the photo', () => {
  assert.equal(wavingParams('raw', 1).whiteBalance.mode, 'custom');
  for (const seconds of [0, 1, 2, 100]) {
    const light = wavingParams('image', seconds).whiteBalance;
    assert(light.mode === 'relative');
    assert(Math.abs(light.temperature) <= 100 && Math.abs(light.tint) <= 100);
  }
});
