import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeEditHolding, describeImportHolding } from './holding.ts';

const CLOSED = { step: 'closed', saved: false } as const;

test('a reload waits for steps and exports, and not for what only someone can end', () => {
  assert.equal(describeEditHolding('settled', CLOSED), null);
  assert.equal(describeEditHolding('storing', CLOSED)?.isStuck, false);
  assert.equal(describeEditHolding('stuck', CLOSED)?.isStuck, true);
  assert.equal(describeEditHolding('settled', { step: 'running', saved: false })?.isStuck, false);
  assert.equal(describeEditHolding('settled', { step: 'done', saved: false })?.isStuck, true);
  assert.equal(describeEditHolding('settled', { step: 'done', saved: true }), null);
  assert.equal(describeEditHolding('settled', { step: 'choose', saved: false }), null);
});

test('a reload waits until all chosen files are on this device', () => {
  const copying = { running: true, photos: 12, photosDone: 3, bytes: 0, bytesDone: 0 };
  const holding = describeImportHolding({ copying, confirming: false });
  assert.deepEqual(holding, { text: '正在匯入照片（3 / 12）', isStuck: false });
  const done = { ...copying, running: false };
  assert.equal(describeImportHolding({ copying: done, confirming: false }), null);
  assert.equal(describeImportHolding({ copying: null, confirming: false }), null);
  assert.equal(describeImportHolding({ copying: null, confirming: true })?.isStuck, true);
});
