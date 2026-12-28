// The usual cases are in syncer.test.ts, with whole devices.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Author } from '../author.ts';
import { addStep, goTo, type History, newHistory } from '../history.ts';
import { defaultParams } from '../params.ts';
import { reconcile } from './reconcile.ts';
import { NOTHING_KNOWN, type SyncState } from './state.ts';

const me: Author = { device: 'p1', kind: 'phone' };
const other: Author = { device: 'c1', kind: 'computer' };
const add = (history: History, exposure: number, by = me) =>
  addStep(history, String(exposure), { ...defaultParams(), exposure }, { by, at: 1 });
const names = (history: History | null) => history?.steps.slice(1).map(({ name }) => name);
const one = add(newHistory(defaultParams()), 1);
const two = add(one, 2);
const synced = ({ steps, current }: History, revision: number, write: string): SyncState => ({
  ...{ ...NOTHING_KNOWN, library: 'one', revision, write, current, editedAt: 10 },
  ids: steps.map(({ id }) => id),
});

test('an older copy of the database takes no steps away', () => {
  const local = { history: two, editedAt: 10, sync: synced(two, 5, 'w5') };
  // The numbers say nothing, because others have gone on.
  const cloud = {
    library: 'two',
    revision: 6,
    write: 'w4',
    history: one,
    editedAt: 9,
    pictured: null,
  };
  const next = reconcile(local, cloud, me);
  assert.deepEqual(names(next.history ?? two), ['1', '2']);
  // Everything has to be sent once more.
  assert.notEqual(next.sync.editedAt, next.editedAt);
  assert.equal(next.sync.apart, null);
});

test('steps that another device has replaced after an undo are gone here too', () => {
  const local = { history: two, editedAt: 10, sync: synced(two, 5, 'w5') };
  const theirs = add(goTo(two, 1), 3, other);
  const next = reconcile(
    local,
    { library: 'one', revision: 6, write: 'w6', history: theirs, editedAt: 20, pictured: null },
    me,
  );
  assert.deepEqual(names(next.history), ['1', '3']);
  assert.equal(next.sync.editedAt, next.editedAt);
});
