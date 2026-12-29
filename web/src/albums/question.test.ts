// A question ends when someone goes back from what it is about.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  openAlbum,
  openAll,
  openPhoto,
  startSelecting,
  switchPhoto,
  togglePanel,
} from '../library/address.ts';
import { type FakeHistory, visit } from '../library/testing/history.ts';
import { albumQuestion, ask } from './question.ts';

const [ALBUM, A, B] = ['1', 'a', 'b'].map(
  (digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`,
) as [string, string, string];
const settle = () => new Promise((resolve) => setImmediate(resolve));
const isAsked = () => albumQuestion.get().asked !== null;

let history: FakeHistory;
beforeEach(() => {
  history = visit();
});

test('going back from the panel of a photo ends it', async () => {
  openAll();
  openPhoto(A);
  togglePanel('albums');
  ask({ about: 'new', ids: [A] });
  // The server gives the same photo another id.
  switchPhoto(B);
  assert.ok(isAsked());
  history.go(-1);
  await settle();
  assert.ok(!isAsked());
});

test('going back from a selection ends it', async () => {
  openAll();
  startSelecting();
  ask({ about: 'new', ids: [A, B] });
  history.go(-1);
  await settle();
  assert.ok(!isAsked());
});

test('going back from an album ends it', async () => {
  openAlbum(ALBUM);
  ask({ about: 'removal', album: ALBUM });
  history.go(-1);
  await settle();
  assert.ok(!isAsked());
});
