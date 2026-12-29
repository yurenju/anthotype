import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Leaving } from '../device/kept.ts';
import { type LogOutSurroundings, tryLeave } from './log-out.ts';

const problem = (code: ErrorCode) => failed(new AppError({ code, stage: 'test', message: '' }));

const NOTHING = { unsent: 0, unsentMarks: 0 };

let done: string[];
let plan: Result<Leaving>;
let answer: Result<null>;
const around: LogOutSurroundings = {
  kept: {
    tryPlanLeaving: async () => plan,
    forget: async (ids) => void done.push(`forget ${ids.join()}`),
  },
  problems: () => new Map(),
  tryLogOut: async () => {
    done.push('log out');
    return answer;
  },
  clear: async () => void done.push('clear'),
};
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  done = [];
  plan = ok({ ids: ['a', 'b'], unsynced: 0, apart: 0, notStored: 0 });
  answer = ok(null);
});

test('when everything is in the cloud, a logout asks nothing', async () => {
  assert.deepEqual(await tryLeave(around, NOTHING, false), ok(null));
  assert.deepEqual(done, ['forget a,b', 'log out', 'clear']);
});

test('someone is told what stays before anything happens', async () => {
  plan = ok({ ids: ['a'], unsynced: 2, apart: 0, notStored: 1 });
  const staying = { unsynced: 2, apart: 0, notStored: 1, ...NOTHING, isUnsure: false };
  assert.deepEqual(await tryLeave(around, NOTHING, false), ok(staying));
  assert.deepEqual(done, []);
  assert.deepEqual(await tryLeave(around, NOTHING, true), ok(null));
  assert.deepEqual(done, ['forget a', 'log out', 'clear']);
});

test('steps that the cloud never takes are named as well', async () => {
  plan = ok({ ids: [], unsynced: 0, apart: 1, notStored: 0 });
  const left = await tryLeave(around, NOTHING, false);
  assert.equal(left.ok && left.value?.apart, 1);
  assert.deepEqual(done, []);
});

test('photos of an import that are still on their way count too', async () => {
  const left = await tryLeave(around, { unsent: 3, unsentMarks: 0 }, false);
  assert.equal(left.ok && left.value?.unsent, 3);
  assert.deepEqual(done, []);
});

test('marks that are not in the cloud count as well', async () => {
  const left = await tryLeave(around, { unsent: 0, unsentMarks: 2 }, false);
  assert.equal(left.ok && left.value?.unsentMarks, 2);
  assert.deepEqual(done, []);
});

test('when nobody can say what is in the cloud, nothing is removed', async () => {
  plan = problem('LOGIN_REQUIRED');
  const left = await tryLeave(around, NOTHING, false);
  assert.equal(left.ok && left.value?.isUnsure, true);
  assert.deepEqual(await tryLeave(around, NOTHING, true), ok(null));
  assert.deepEqual(done, ['forget ', 'log out', 'clear']);
});

test('without a network, there is no logout', async () => {
  plan = problem('OFFLINE');
  assert.deepEqual(await tryLeave(around, NOTHING, true), plan);
  assert.deepEqual(done, []);
});

test('when the logout fails, the library stays', async () => {
  answer = problem('CLOUD_UNAVAILABLE');
  assert.deepEqual(await tryLeave(around, NOTHING, false), answer);
  assert.deepEqual(done, ['forget a,b', 'log out']);
});
