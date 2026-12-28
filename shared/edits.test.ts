import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeEdits, type Version } from './edits.ts';

/** One letter for each step. */
const version = (letters: string, editedAt: number, current = letters.length - 1) => ({
  steps: letters.split('').map((id) => ({ id })),
  ...{ editedAt, current },
});
const read = ({ steps, current }: Version<{ id: string }>) =>
  [steps.map(({ id }) => id).join(''), steps[current]?.id] as const;

test('first what both share, then the earlier steps, then the later ones', () => {
  const phone = version('oabc', 10);
  const computer = version('oaxy', 20);
  assert.deepEqual(read(mergeEdits(phone, computer)), ['oabcxy', 'y']);
  assert.deepEqual(read(mergeEdits(computer, phone)), ['oabcxy', 'y']);
});

test('undone steps stay, and the later device decides what is shown', () => {
  assert.deepEqual(read(mergeEdits(version('oabc', 10, 1), version('oaxy', 20, 2))), [
    'oabcxy',
    'x',
  ]);
  assert.deepEqual(read(mergeEdits(version('oabc', 10), version('oaxy', 20, 0))), ['oabcxy', 'o']);
});

test('one that only went on is not doubled', () => {
  assert.deepEqual(read(mergeEdits(version('oa', 30, 0), version('oabc', 20))), ['oabc', 'o']);
});

test('merging again changes nothing, whoever does it', () => {
  const [one, other] = [version('oabc', 10), version('oaxy', 20, 2)];
  const merged = mergeEdits(one, other);
  for (const again of [one, other, merged]) {
    assert.deepEqual(read(mergeEdits(merged, again)), read(merged));
    assert.deepEqual(read(mergeEdits(again, merged)), read(merged));
  }
});

test('two devices that merge at the same time come to the same end', () => {
  // Both have edited again after the merge.
  const phone = version('oabcxyp', 30);
  const computer = version('oabcxyq', 30);
  assert.deepEqual(read(mergeEdits(phone, computer)), read(mergeEdits(computer, phone)));
});

test('three devices keep the steps of all of them', () => {
  const merged = mergeEdits(mergeEdits(version('oa', 10), version('ob', 20)), version('oc', 15));
  assert.deepEqual(read(merged)[0].split('').toSorted().join(''), 'abco');
  assert.equal(read(merged)[1], 'b');
});
