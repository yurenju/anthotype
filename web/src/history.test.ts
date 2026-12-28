import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addStep, currentParams, goTo, newHistory, readHistory } from './history.ts';
import { defaultParams } from './params.ts';

const exposed = (exposure: number) => ({ ...defaultParams(), exposure });
const three = addStep(addStep(newHistory(exposed(0)), 'one', exposed(1)), 'two', exposed(2));
const names = ({ steps }: { steps: { name: string }[] }) => steps.map((step) => step.name);

test('steps add up and any of them can be shown again', () => {
  assert.deepEqual(names(three), ['打開照片', 'one', 'two']);
  assert.equal(currentParams(three).exposure, 2);
  const back = goTo(three, 0);
  assert.equal(currentParams(back).exposure, 0);
  assert.equal(back.steps.length, 3);
  assert.equal(currentParams(goTo(back, 2)).exposure, 2);
});

test('a change after an undo drops the steps behind it', () => {
  const changed = addStep(goTo(three, 1), 'other', exposed(-1));
  assert.deepEqual(names(changed), ['打開照片', 'one', 'other']);
  assert.equal(changed.current, 2);
});

test('the same parameters are no step, and keep what was undone', () => {
  const back = goTo(three, 1);
  assert.equal(addStep(back, 'nothing', exposed(1)), back);
});

test('there is nothing before the first and after the last step', () => {
  assert.equal(goTo(three, -1), three);
  assert.equal(goTo(three, 3), three);
  // Or it would count as a change of the photo.
  assert.equal(goTo(three, 2), three);
});

test('survives being saved', () => {
  assert.deepEqual(readHistory(structuredClone(three)), three);
});

test('steps that this version does not fully know are not read', () => {
  const [first, ...rest] = three.steps;
  const { params } = three.steps[1] as (typeof three.steps)[number];
  assert.equal(readHistory({ ...three, branches: [] }), null);
  assert.equal(readHistory({ ...three, steps: [{ ...first, at: 1 }, ...rest] }), null);
  const newer = { name: 'new', params: { ...params, masks: [] } };
  // Also when it was undone.
  assert.equal(readHistory({ steps: [first, newer], current: 0 }), null);
});
