import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeEdits } from '../../shared/edits.ts';
import type { Author } from './author.ts';
import { addStep, goTo, type History, newHistory } from './history.ts';
import { defaultParams } from './params.ts';
import { headSteps } from './step-groups.ts';

const phone: Author = { device: 'p1', kind: 'phone' };
const otherPhone: Author = { device: 'p2', kind: 'phone' };
const computer: Author = { device: 'c1', kind: 'computer' };
const add = (history: History, by: Author, ...exposures: number[]) =>
  exposures.reduce(
    (before, exposure) =>
      addStep(before, String(exposure), { ...defaultParams(), exposure }, { by, at: 1 }),
    history,
  );
const merge = (one: History, other: History) =>
  mergeEdits({ ...one, editedAt: 1 }, { ...other, editedAt: 2 }).steps;

test('steps in a row have no headings, whoever has made them', () => {
  const steps = add(add(newHistory(defaultParams()), phone, 1), computer, 2);
  assert.equal(headSteps(steps.steps, phone), null);
  // An undo in between is no split either.
  const { steps: changed } = add(goTo(steps, 1), phone, 3);
  assert.equal(headSteps(changed, phone), null);
});

test('steps that were made apart are under their device', () => {
  const shared = add(newHistory(defaultParams()), phone, 1);
  const steps = merge(add(shared, phone, 2), add(shared, computer, 3, 4));
  const heads = ['分開修之前', '分開修之前', '手機', '電腦', '電腦'];
  assert.deepEqual(headSteps(steps, phone), heads);
  assert.deepEqual(headSteps(steps, computer), heads);
});

test('of two phones, one is the other one', () => {
  const shared = newHistory(defaultParams());
  const steps = merge(add(shared, phone, 1), add(shared, otherPhone, 2));
  assert.deepEqual(headSteps(steps, phone), ['分開修之前', '手機', '另一台手機']);
  assert.deepEqual(headSteps(steps, otherPhone), ['分開修之前', '另一台手機', '手機']);
});
