import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  address,
  closeNext,
  closePhoto,
  closePlace,
  openPanel,
  openAlbum,
  openAll,
  openPhoto,
  openTrash,
  startSelecting,
  stopSelecting,
  switchPhoto,
  togglePanel,
} from './address.ts';
import { openNow, visit } from './testing/history.ts';

const [A, B] = ['1', '2'].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`) as [
  string,
  string,
];

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the same button closes its panel, and the other one replaces it', async () => {
  const history = visit(`#photo=${A}`);
  assert.deepEqual(openNow(), { photo: A, panel: null });
  togglePanel('info');
  togglePanel('original');
  assert.deepEqual(openNow(), { photo: A, panel: 'original' });
  // One step back closes the panel, not one step for each.
  assert.equal(history.entries.length, 2);
  togglePanel('original');
  await settle();
  assert.deepEqual(openNow(), { photo: A, panel: null });
});

test('a page that was opened with a photo goes to the grid when it closes', async () => {
  const history = visit(`#photo=${A}`);
  togglePanel('info');
  closePhoto();
  await settle();
  assert.deepEqual(openNow(), { photo: null, panel: null });
  assert.equal(history.location.hash, '#all');
});

test('going back closes the panel first and then the photo, also when pressed twice', async () => {
  const history = visit();
  openPhoto(A);
  togglePanel('info');
  closeNext();
  closeNext();
  await settle();
  assert.deepEqual(openNow(), { photo: A, panel: null });
  closeNext();
  closeNext();
  await settle();
  assert.deepEqual(openNow(), { photo: null, panel: null });
  assert.equal(history.at, 0);
});

test('the photo that was shown last counts, whatever an older entry says', async () => {
  const history = visit();
  openPhoto(A);
  togglePanel('info');
  switchPhoto(B);
  closeNext();
  await settle();
  assert.deepEqual(openNow(), { photo: B, panel: null });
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
  assert.deepEqual(openNow(), { photo: B, panel: 'edit' });
  closeNext();
  await settle();
  assert.deepEqual(openNow(), { photo: B, panel: null });
});

test('going back ends a selection first, and only then leaves the library', async () => {
  const history = visit('#all');
  const isSelecting = () => address.get().isSelecting;
  assert.equal(startSelecting(), true);
  assert.equal(startSelecting(), false);
  assert.deepEqual([isSelecting(), history.at, history.location.hash], [true, 1, '#all']);
  history.go(-1);
  await settle();
  assert.deepEqual([isSelecting(), history.at], [false, 0]);
  // The same with a button, also when it is pressed twice.
  startSelecting();
  stopSelecting();
  stopSelecting();
  assert.equal(isSelecting(), false);
  // The browser is still on its way.
  openPhoto(A);
  assert.equal(startSelecting(), false);
  await settle();
  assert.deepEqual([isSelecting(), history.at, address.get().photo], [false, 0, null]);
  // A photo can be opened from there as always.
  openPhoto(A);
  assert.equal(startSelecting(), false);
  assert.equal(history.entries.length, 2);
});

test('a page that is loaded again while someone selects can still go back', async () => {
  const history = visit('#all');
  startSelecting();
  address.set({ isSelecting: false });
  history.dispatchEvent(new Event('popstate'));
  assert.equal(address.get().isSelecting, true);
  stopSelecting();
  await settle();
  assert.equal(history.at, 0);
});

test('the trash is a place of its own, with the back button and after a reload', async () => {
  const history = visit();
  const isInTrash = () => address.get().isInTrash;
  openTrash();
  openTrash();
  assert.deepEqual([isInTrash(), history.at, history.location.hash], [true, 1, '#trash']);
  openPhoto(A);
  switchPhoto(B);
  history.dispatchEvent(new Event('pagehide'));
  assert.equal(history.location.hash, `#trash/photo=${B}`);
  closePhoto();
  await settle();
  assert.deepEqual([isInTrash(), history.at, address.get().photo], [true, 1, null]);
  assert.equal(startSelecting(), true);
  assert.deepEqual([isInTrash(), history.location.hash], [true, '#trash']);
  stopSelecting();
  await settle();
  closePlace();
  closePlace();
  await settle();
  assert.deepEqual([isInTrash(), history.at, history.location.hash], [false, 0, '']);
});

test('a page that was opened in the trash has the library behind it', async () => {
  const history = visit(`#trash/photo=${A}`);
  assert.deepEqual([address.get().isInTrash, address.get().photo], [true, A]);
  closePhoto();
  await settle();
  assert.deepEqual([address.get().isInTrash, address.get().photo], [true, null]);
  assert.equal(history.location.hash, '#trash');
  closePlace();
  await settle();
  assert.deepEqual([address.get().isInTrash, history.location.hash], [false, '']);
});

/** Where someone is, without the photo. */
const place = () => {
  const { isInAlbums, album, isInTrash } = address.get();
  return isInAlbums ? 'albums' : isInTrash ? 'trash' : (album ?? 'all');
};

test('it begins with the albums, and going back from any place leads there', async () => {
  const history = visit();
  assert.equal(place(), 'albums');
  // There are no photos to select.
  assert.equal(startSelecting(), false);
  for (const [open, name, hash] of [
    [openAll, 'all', '#all'],
    [() => openAlbum(B), B, `#album=${B}`],
  ] as const) {
    open();
    open();
    assert.deepEqual([place(), history.at, history.location.hash], [name, 1, hash]);
    openPhoto(A);
    assert.deepEqual([place(), address.get().photo], [name, A]);
    history.go(-2);
    await settle();
    assert.deepEqual([place(), history.at, address.get().photo], ['albums', 0, null]);
    open();
    closePlace();
    closePlace();
    await settle();
    assert.deepEqual([place(), history.at, history.location.hash], ['albums', 0, '']);
  }
});

test('an album and a photo in it are there again after a reload', async () => {
  const history = visit(`#album=${B}/photo=${A}`);
  assert.deepEqual([place(), address.get().photo], [B, A]);
  switchPhoto(B);
  history.dispatchEvent(new Event('pagehide'));
  assert.equal(history.location.hash, `#album=${B}/photo=${B}`);
  closePhoto();
  await settle();
  assert.deepEqual([place(), address.get().photo, history.location.hash], [B, null, `#album=${B}`]);
  // Nothing is behind it, so the albums take its place.
  closePlace();
  await settle();
  assert.deepEqual([place(), history.at, history.location.hash], ['albums', 0, '']);
});

test('the trash leads back to where it was opened, and other addresses to the albums', async () => {
  visit();
  openAll();
  openTrash();
  assert.equal(place(), 'trash');
  closePlace();
  await settle();
  assert.equal(place(), 'all');
  for (const hash of ['#albums', '#album=something', '#something']) {
    visit(hash);
    assert.equal(place(), 'albums');
  }
});
