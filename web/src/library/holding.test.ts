import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeEditHolding, describeImportHolding } from './holding.ts';

const CLOSED = { step: 'closed', saved: false, shared: false } as const;

test('a reload waits for steps and exports, and not for what only someone can end', () => {
  assert.equal(describeEditHolding('settled', CLOSED), null);
  assert.equal(describeEditHolding('storing', CLOSED)?.isStuck, false);
  assert.equal(describeEditHolding('stuck', CLOSED)?.isStuck, true);
  assert.equal(
    describeEditHolding('settled', { ...CLOSED, step: 'running', saved: false })?.isStuck,
    false,
  );
  assert.equal(
    describeEditHolding('settled', { ...CLOSED, step: 'done', saved: false })?.isStuck,
    true,
  );
  assert.equal(describeEditHolding('settled', { ...CLOSED, step: 'done', saved: true }), null);
  assert.equal(describeEditHolding('settled', { ...CLOSED, step: 'done', shared: true }), null);
  assert.equal(describeEditHolding('settled', { ...CLOSED, step: 'choose', saved: false }), null);
});

test('a reload waits until all chosen files are on this device', () => {
  const copying = { running: true, photos: 12, photosDone: 3, bytes: 0, bytesDone: 0 };
  const holding = describeImportHolding({
    copying,
    confirming: false,
    choosingLightroom: false,
    missed: [],
  });
  assert.deepEqual(holding, { text: '正在匯入照片（3 / 12）', isStuck: false });
  const done = { ...copying, running: false };
  assert.equal(
    describeImportHolding({
      copying: done,
      confirming: false,
      choosingLightroom: false,
      missed: [],
    }),
    null,
  );
  assert.equal(
    describeImportHolding({
      copying: null,
      confirming: false,
      choosingLightroom: false,
      missed: [],
    }),
    null,
  );
  assert.equal(
    describeImportHolding({ copying: null, confirming: true, choosingLightroom: false, missed: [] })
      ?.isStuck,
    true,
  );
  const choosing = { copying: null, confirming: false, choosingLightroom: true, missed: [] };
  assert.equal(describeImportHolding(choosing)?.isStuck, true);
  // The list of them and the way to try again are only in this page.
  const missed = [{ name: 'IMG_1.jpg', code: 'IMPORT_INTERRUPTED' as const }];
  const left = describeImportHolding({
    copying: done,
    confirming: false,
    choosingLightroom: false,
    missed,
  });
  assert.deepEqual(left, { text: '有 1 個檔案沒有匯入', isStuck: true });
});
