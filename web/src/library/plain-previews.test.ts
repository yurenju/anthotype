import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { filePreviewPath } from '../../../shared/library.ts';
import { failed, ok } from '../../../shared/result.ts';
import { sha256 } from '../import/testing/cloud.ts';
import { settle } from '../testing/edit-page.ts';
import { PlainPreviews } from './plain-previews.ts';

let sent: string[];
let problem: ErrorCode | null;
let beReady: () => void;
let plain: PlainPreviews;
const pathOf = (hash: string, content: string) =>
  filePreviewPath(hash, sha256(new TextEncoder().encode(content)));

beforeEach(() => {
  mock.method(console, 'warn', () => {});
  sent = [];
  problem = null;
  plain = new PlainPreviews({
    trySend: async (path) => {
      sent.push(path);
      return problem ? failed(new AppError({ code: problem, stage: 'test', message: '' })) : ok({});
    },
    digest: async (bytes) => sha256(new Uint8Array(bytes)),
    onReady: (work) => (beReady = work),
  });
});

test('a new picture is there at once, and the cloud gets it as soon as it can', async () => {
  problem = 'OFFLINE';
  plain.add('raw', new Blob(['look']));
  assert.equal(await plain.store.get().made.get('raw')?.text(), 'look');
  await settle();
  problem = null;
  beReady();
  await settle();
  assert.deepEqual(sent, [pathOf('raw', 'look'), pathOf('raw', 'look')]);
  beReady();
  await settle();
  assert.equal(sent.length, 2);
});

test('what the cloud does not take is not sent again, and a logout forgets the rest', async () => {
  problem = 'REQUEST_TOO_LARGE';
  plain.add('raw', new Blob(['look']));
  await settle();
  beReady();
  await settle();
  assert.equal(sent.length, 1);
  problem = 'OFFLINE';
  plain.add('other', new Blob(['other']));
  await settle();
  plain.clear();
  beReady();
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(plain.store.get().made.size, 0);
});

test('only the last pictures stay in memory', async () => {
  for (let i = 0; i < 12; i++) plain.add(`${i}`, new Blob([`${i}`]));
  const made = [...plain.store.get().made.keys()];
  assert.deepEqual([made.length, made[0], made.at(-1)], [10, '2', '11']);
  await settle();
});

test('a picture that is about to be sent stays here after a logout', async () => {
  plain.add('raw', new Blob(['look']));
  plain.clear();
  await settle();
  assert.deepEqual(sent, []);
});
