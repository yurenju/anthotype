// The photo that is open leaves the album in which someone looks at it, or
// stays on the screen.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  address,
  closePhoto,
  openAlbum,
  openAll,
  openPhoto,
  switchPhoto,
  togglePanel,
} from '../library/address.ts';
import { openNow, visit } from '../library/testing/history.ts';
import { ofOpenPhoto } from './open-photo.ts';

const [TRIP, STREET, A, B] = ['1', '2', 'a', 'b'].map(
  (digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`,
) as [string, string, string, string];

let next: string | null;
/** What was done, and which photo was on the screen then. */
let done: unknown[][];
const actions = ofOpenPhoto({
  put: (album, ids) => done.push(['put', album, ...ids, address.get().photo]),
  takeOut: (album, ids) => done.push(['out', album, ...ids, address.get().photo]),
  setCover: (album, id) => done.push(['cover', album, id, address.get().photo]),
  leaveOpenPhoto: () => (next ? switchPhoto(next) : closePhoto()),
});
beforeEach(() => {
  next = B;
  done = [];
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Someone looks at photo A, and has opened the panel. */
function look(openPlace: () => void) {
  const history = visit();
  openPlace();
  openPhoto(A);
  togglePanel('albums');
  return history;
}

test('whatever is done with it, the panel closes and the photo stays', async () => {
  for (const act of [
    () => actions.put(STREET),
    () => actions.takeOut(STREET),
    () => actions.setCover(TRIP),
  ]) {
    const history = look(() => openAlbum(TRIP));
    act();
    await settle();
    assert.deepEqual(openNow(), { photo: A, panel: null });
    assert.equal(history.location.hash, `#album=${TRIP}/photo=${A}`);
  }
  assert.deepEqual(done, [
    ['put', STREET, A, A],
    ['out', STREET, A, A],
    ['cover', TRIP, A, A],
  ]);
});

test('taken out of the open album, the next photo is there before it is gone', async () => {
  const history = look(() => openAlbum(TRIP));
  actions.takeOut(TRIP);
  assert.deepEqual(done, [['out', TRIP, A, B]]);
  await settle();
  assert.deepEqual(openNow(), { photo: B, panel: null });
  // Going back leads to the album.
  history.go(-1);
  await settle();
  assert.deepEqual([openNow().photo, address.get().album], [null, TRIP]);
});

test('taking out the last photo leads back to the empty album', async () => {
  next = null;
  // Also when the page was opened with the photo.
  for (const start of [
    () => look(() => openAlbum(TRIP)),
    () => {
      const history = visit(`#album=${TRIP}/photo=${A}`);
      togglePanel('albums');
      return history;
    },
  ]) {
    const history = start();
    actions.takeOut(TRIP);
    assert.deepEqual(done.pop(), ['out', TRIP, A, null]);
    await settle();
    assert.deepEqual([openNow().photo, address.get().album], [null, TRIP]);
    assert.equal(history.location.hash, `#album=${TRIP}`);
  }
});

test('among all photos, one that leaves an album stays on the screen', async () => {
  look(openAll);
  actions.takeOut(TRIP);
  await settle();
  assert.deepEqual([openNow().photo, done], [A, [['out', TRIP, A, A]]]);
});

test('nothing happens when the photo is gone by then', () => {
  visit(`#album=${TRIP}`);
  actions.put(STREET);
  actions.takeOut(TRIP);
  actions.setCover(TRIP);
  assert.deepEqual(done, []);
});
