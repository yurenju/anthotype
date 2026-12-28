import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addStep,
  currentParams,
  goTo,
  hasNoIds,
  type History,
  newHistory,
  readHistory,
} from './history.ts';
import { defaultParams, type Params } from './params.ts';

const made = { by: { device: 'here', kind: 'phone' }, at: 7 } as const;
const add = (history: History, name: string, params: Params) =>
  addStep(history, name, params, made);
const exposed = (exposure: number) => ({ ...defaultParams(), exposure });
const three = add(add(newHistory(exposed(0)), 'one', exposed(1)), 'two', exposed(2));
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
  const changed = add(goTo(three, 1), 'other', exposed(-1));
  assert.deepEqual(names(changed), ['打開照片', 'one', 'other']);
  assert.equal(changed.current, 2);
});

test('the same parameters are no step, and keep what was undone', () => {
  const back = goTo(three, 1);
  assert.equal(add(back, 'nothing', exposed(1)), back);
});

test('there is nothing before the first and after the last step', () => {
  assert.equal(goTo(three, -1), three);
  assert.equal(goTo(three, 3), three);
  // Or it would count as a change of the photo.
  assert.equal(goTo(three, 2), three);
});

test('survives being saved', () => {
  assert.deepEqual(readHistory(structuredClone(three), made), three);
});

test('steps that this version does not fully know are not read', () => {
  const [first, ...rest] = three.steps;
  const { params } = three.steps[1] as (typeof three.steps)[number];
  assert.equal(readHistory({ ...three, branches: [] }, made), null);
  assert.equal(readHistory({ ...three, steps: [{ ...first, stars: 1 }, ...rest] }, made), null);
  const newer = { name: 'new', params: { ...params, grain: 5 } };
  // Also when it was undone.
  assert.equal(readHistory({ steps: [first, newer], current: 0 }, made), null);
});

test('every step says who has made it and what came before', () => {
  const [first, one, two] = three.steps;
  assert.deepEqual([first?.id, first?.by, first?.at, first?.after], ['open', null, null, null]);
  assert.deepEqual([one?.by, one?.at, one?.after], [made.by, 7, 'open']);
  assert.equal(two?.after, one?.id);
  const other = add(goTo(three, 1), 'other', exposed(-1)).steps[2];
  assert.equal(other?.after, one?.id);
  assert.notEqual(other?.id, two?.id);
});

test('steps of an older version get what they did not say', () => {
  const steps = three.steps.map(({ name, params }) => ({ name, params }));
  const stored = { steps, current: 1 };
  assert.equal(hasNoIds(stored), true);
  const read = readHistory(stored, made);
  assert.ok(read);
  assert.equal(hasNoIds(read), false);
  assert.equal(new Set(read.steps.map(({ id }) => id)).size, 3);
  // The same on every device, or their steps would share nothing.
  assert.deepEqual(read.steps[0], three.steps[0]);
  assert.deepEqual([read.steps[2]?.by, read.steps[2]?.at], [made.by, 7]);
  assert.equal(read.steps[2]?.after, read.steps[1]?.id);
  // Read again, they are still the same.
  assert.deepEqual(readHistory(structuredClone(read), made), read);
});
