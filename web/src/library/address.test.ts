import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  address,
  closeNext,
  closePhoto,
  openPanel,
  openPhoto,
  switchPhoto,
  togglePanel,
} from './address.ts';
import { visit } from './testing/history.ts';

const [A, B] = ['1', '2'].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`) as [
  string,
  string,
];

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the same button closes its panel, and the other one replaces it', async () => {
  const history = visit(`#photo=${A}`);
  assert.deepEqual(address.get(), { photo: A, panel: null });
  togglePanel('info');
  togglePanel('original');
  assert.deepEqual(address.get(), { photo: A, panel: 'original' });
  // One step back closes the panel, not one step for each.
  assert.equal(history.entries.length, 2);
  togglePanel('original');
  await settle();
  assert.deepEqual(address.get(), { photo: A, panel: null });
});

test('a page that was opened with a photo goes to the grid when it closes', async () => {
  const history = visit(`#photo=${A}`);
  togglePanel('info');
  closePhoto();
  await settle();
  assert.deepEqual(address.get(), { photo: null, panel: null });
  assert.equal(history.location.hash, '');
});

test('going back closes the panel first and then the photo, also when pressed twice', async () => {
  const history = visit();
  openPhoto(A);
  togglePanel('info');
  closeNext();
  closeNext();
  await settle();
  assert.deepEqual(address.get(), { photo: A, panel: null });
  closeNext();
  closeNext();
  await settle();
  assert.deepEqual(address.get(), { photo: null, panel: null });
  assert.equal(history.at, 0);
});

test('the photo that was shown last counts, whatever an older entry says', async () => {
  const history = visit();
  openPhoto(A);
  togglePanel('info');
  switchPhoto(B);
  closeNext();
  await settle();
  assert.deepEqual(address.get(), { photo: B, panel: null });
  assert.equal(history.location.hash, `#photo=${B}`);
});

test('an address that is no photo opens nothing', () => {
  visit('#photo=something');
  assert.equal(address.get().photo, null);
});

test('editing takes the place of a panel, and going back only ends the editing', async () => {
  const history = visit();
  openPhoto(A);
  openPanel('info');
  openPanel('edit');
  assert.equal(history.entries.length, 3);
  switchPhoto(B);
  assert.deepEqual(address.get(), { photo: B, panel: 'edit' });
  closeNext();
  await settle();
  assert.deepEqual(address.get(), { photo: B, panel: null });
});
