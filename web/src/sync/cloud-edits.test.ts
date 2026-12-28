import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ok } from '../../../shared/result.ts';
import type { Author } from '../author.ts';
import { addStep, newHistory } from '../history.ts';
import { FakeCloud } from '../import/testing/cloud.ts';
import { defaultParams } from '../params.ts';
import { splitSteps, tryFetchEdits, trySendEdits } from './cloud-edits.ts';
import { addToLibrary, hashOf } from './testing/machine.ts';

const me: Author = { device: 'p1', kind: 'phone' };
const many = Array.from({ length: 8 }, (_, i) => i + 1).reduce(
  (history, exposure) =>
    addStep(history, `步驟 ${exposure}`, { ...defaultParams(), exposure }, { by: me, at: 1 }),
  newHistory(defaultParams()),
);
const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

test('steps are split by their size in bytes, in their order', () => {
  const limit = bytesOf(many.steps.slice(0, 4));
  const parts = splitSteps(many.steps, limit);
  assert.deepEqual(parts.flat(), many.steps);
  assert.ok(parts.length > 1);
  for (const part of parts) assert.ok(bytesOf(part) <= limit);
  // One that is too large still goes alone, and the Worker has the last word.
  assert.equal(splitSteps(many.steps, 1).length, many.steps.length);
  assert.deepEqual(splitSteps([]), [[]]);
});

test('large steps are sent ahead, and come back as they were', async () => {
  const cloud = new FakeCloud();
  addToLibrary(cloud, 'a.dng');
  const send = async <T>(path: string, init?: RequestInit) =>
    ok((await (await cloud.fetch(path, init)).json()) as T);
  const name = 'x'.repeat(200_000);
  const steps = many.steps.map((step) => ({ ...step, name }));
  const edits = { write: crypto.randomUUID(), after: null, keep: 0, current: 8, editedAt: 1 };
  const ids = steps.map(({ id }) => id);
  assert.equal((await trySendEdits(send, hashOf('a.dng'), { ...edits, ids, steps })).ok, true);
  assert.equal(cloud.count(/^POST .*\/edits\/steps$/), 4);
  assert.equal(cloud.count(/^PUT /), 1);
  const back = await tryFetchEdits(send, hashOf('a.dng'), me);
  assert.deepEqual(back.ok && back.value.history?.steps, steps);
});
