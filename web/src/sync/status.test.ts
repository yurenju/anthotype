import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode } from '../../../shared/errors.ts';
import { showsLogin } from '../cloud/api.ts';
import { countKept, countUnsynced, describeEdits, describeSync } from './status.ts';

const here = (current: number, revision: number, isSynced: boolean) => ({
  ...{ current, revision, isSynced, library: null, bytes: 0 },
});

test('it only says that it is synced when the cloud has said so', () => {
  assert.equal(describeSync(true, 'OFFLINE').text, '已同步');
  assert.equal(describeSync(false, null).text, '同步中…');
  assert.equal(describeSync(false, 'OFFLINE').text, '等網路，先存在這裡');
  assert.equal(describeSync(false, 'LOGIN_REQUIRED').needsLogin, true);
  assert.equal(describeSync(false, 'CLOUD_UNAVAILABLE').icon, 'waiting');
});

test('the information counts the steps that someone sees', () => {
  assert.equal(describeEdits(undefined, null, null), '還沒修過');
  assert.equal(describeEdits(undefined, { current: 3, revision: 2 }, null), '3 步，已同步');
  // What the cloud has said about the photo is from before the last step here.
  assert.equal(describeEdits(here(4, 3, true), { current: 3, revision: 2 }, null), '4 步，已同步');
  assert.equal(
    describeEdits(here(4, 2, false), { current: 3, revision: 2 }, 'OFFLINE'),
    '4 步，等網路同步',
  );
  // Another device has gone on.
  assert.equal(describeEdits(here(4, 2, true), { current: 7, revision: 3 }, null), '7 步，已同步');
  assert.equal(describeEdits(here(0, 3, true), { current: 3, revision: 2 }, null), '還沒修過');
  // The library has not answered yet.
  assert.equal(describeEdits(undefined, undefined, null), null);
});

test('only photos that the cloud takes are still to be sent', () => {
  const photos = new Map([
    ['a', here(1, 1, true)],
    ['b', here(1, 1, false)],
    ['c', here(1, 0, false)],
    ['d', here(1, 0, false)],
  ]);
  const problems = new Map<string, ErrorCode>([
    ['c', 'FILE_UNKNOWN'],
    ['d', 'EDITS_OF_OTHER_FILE'],
  ]);
  assert.equal(countUnsynced({ photos, trouble: null, problems }), 1);
});

test('only originals that are here take space', () => {
  const photos = new Map([
    ['a', { ...here(1, 1, true), bytes: 20 }],
    ['b', here(1, 1, true)],
    ['c', { ...here(1, 0, false), bytes: 5 }],
  ]);
  const status = { photos, trouble: null, problems: new Map() };
  assert.deepEqual(countKept(status), { photos: 2, bytes: 25 });
});

test('an expired login waits until someone is done with the photo', () => {
  const expired = { state: 'logged-in', expired: true, isAsked: false } as const;
  assert.equal(showsLogin(expired, true), false);
  assert.equal(showsLogin(expired, false), true);
  assert.equal(showsLogin({ ...expired, isAsked: true }, true), true);
  assert.equal(showsLogin({ ...expired, expired: false }, false), false);
});
