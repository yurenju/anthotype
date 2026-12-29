import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeSyncState } from './diagnostics.ts';

const hash = (digit: string) => digit.repeat(64);

test('the state of the sync says what waits and why', () => {
  const state = describeSyncState({
    photos: new Map([
      [hash('a'), { current: 3, revision: 2, isSynced: true, library: null, bytes: 0 }],
      [hash('b'), { current: 1, revision: 0, isSynced: false, library: null, bytes: 0 }],
      [hash('c'), { current: 1, revision: 4, isSynced: false, library: null, bytes: 0 }],
    ]),
    trouble: 'OFFLINE',
    problems: new Map([[hash('b'), 'FILE_UNKNOWN']]),
  });
  assert.deepEqual(state, {
    trouble: 'OFFLINE',
    // The other one is not in the library.
    unsynced: 1,
    waiting: [
      { photo: 'bbbbbbbb', revision: 0, code: 'FILE_UNKNOWN' },
      { photo: 'cccccccc', revision: 4, code: null },
    ],
  });
});

test('without a sync, there is no state of it', () => {
  const nothing = { photos: null, trouble: null, problems: new Map() };
  assert.equal(describeSyncState(nothing), null);
});
