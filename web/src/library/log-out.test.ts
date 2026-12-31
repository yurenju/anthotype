import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Leaving } from '../device/kept.ts';
import { type LogOutSurroundings, tryLeave } from './log-out.ts';

const problem = (code: ErrorCode) => failed(new AppError({ code, stage: 'test', message: '' }));

const NOTHING = { unsent: 0, unmoved: 0, unsentMarks: 0, unsentAlbums: 0 };

let done: string[];
let plan: Result<Leaving>;
let answer: Result<null>;
let forgotten: Result<null>;
const around: LogOutSurroundings = {
  kept: {
    tryPlanLeaving: async () => {
      // What it does not know about would stay here.
      assert.equal(done.at(-1), 'stop');
      return plan;
    },
    forget: async (ids) => void done.push(`forget ${ids.join()}`),
  },
  stop: async () => void done.push('stop'),
  tryForgetLightroom: async () => {
    done.push('forget Lightroom');
    return forgotten;
  },
  tryLogOut: async () => {
    done.push('log out');
    return answer;
  },
  clear: async () => void done.push('clear'),
};
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  done = [];
  plan = ok({ ids: ['a', 'b'], unsynced: 0, notStored: 0 });
  answer = forgotten = ok(null);
});

test('when everything is in the cloud, a logout asks nothing', async () => {
  assert.deepEqual(await tryLeave(around, NOTHING, false), ok(null));
  assert.deepEqual(done, ['stop', 'forget Lightroom', 'forget a,b', 'log out', 'clear']);
});

test('someone is told what stays before anything happens', async () => {
  plan = ok({ ids: ['a'], unsynced: 2, notStored: 1 });
  const staying = { unsynced: 2, notStored: 1, ...NOTHING, isUnsure: false };
  assert.deepEqual(await tryLeave(around, NOTHING, false), ok(staying));
  assert.deepEqual(done, ['stop']);
  done = [];
  assert.deepEqual(await tryLeave(around, NOTHING, true), ok(null));
  assert.deepEqual(done, ['stop', 'forget Lightroom', 'forget a', 'log out', 'clear']);
});

test('photos of an import that are still on their way count too', async () => {
  const left = await tryLeave(around, { ...NOTHING, unsent: 3 }, false);
  assert.equal(left.ok && left.value?.unsent, 3);
  assert.deepEqual(done, ['stop']);
});

test('an import from Lightroom that has not ended counts too', async () => {
  const left = await tryLeave(around, { ...NOTHING, unmoved: 30 }, false);
  assert.equal(left.ok && left.value?.unmoved, 30);
});

test('marks and albums that are not in the cloud count as well', async () => {
  const left = await tryLeave(around, { ...NOTHING, unsentMarks: 2 }, false);
  assert.equal(left.ok && left.value?.unsentMarks, 2);
  const other = await tryLeave(around, { ...NOTHING, unsentAlbums: 2 }, false);
  assert.equal(other.ok && other.value?.unsentAlbums, 2);
  assert.deepEqual(done, ['stop', 'stop']);
});

test('when nobody can say what is in the cloud, nothing is removed', async () => {
  plan = problem('LOGIN_REQUIRED');
  const left = await tryLeave(around, NOTHING, false);
  assert.equal(left.ok && left.value?.isUnsure, true);
  done = [];
  assert.deepEqual(await tryLeave(around, NOTHING, true), ok(null));
  assert.deepEqual(done, ['stop', 'forget Lightroom', 'forget ', 'log out', 'clear']);
});

test('without a network, there is no logout', async () => {
  plan = problem('OFFLINE');
  assert.deepEqual(await tryLeave(around, NOTHING, true), plan);
  assert.deepEqual(done, ['stop']);
});

test('when the logout fails, the library stays', async () => {
  answer = problem('CLOUD_UNAVAILABLE');
  assert.deepEqual(await tryLeave(around, NOTHING, false), answer);
  assert.deepEqual(done, ['stop', 'forget Lightroom', 'forget a,b', 'log out']);
});

test('someone who comes next must not get the folders of Lightroom', async () => {
  forgotten = problem('DEVICE_STORAGE_FAILED');
  assert.deepEqual(await tryLeave(around, NOTHING, true), forgotten);
  assert.deepEqual(done, ['stop', 'forget Lightroom']);
});
