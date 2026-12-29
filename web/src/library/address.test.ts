import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  address,
  closeNext,
  closePhoto,
  closePlace,
  leaveAlbum,
  openPanel,
  openAlbum,
  openAll,
  openPhoto,
  openTrash,
  startAdding,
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
  const history = visit('#albums');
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
  assert.deepEqual([isInTrash(), history.at, history.location.hash], [false, 0, '#albums']);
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
  assert.deepEqual([address.get().isInTrash, history.location.hash], [false, '#albums']);
});

/** Where someone is, without the photo. */
const place = () => {
  const { isInAlbums, album, isInTrash } = address.get();
  return isInAlbums ? 'albums' : isInTrash ? 'trash' : (album ?? 'all');
};

test('going back from any place leads to the albums', async () => {
  const history = visit('#albums');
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
    assert.deepEqual([place(), history.at, history.location.hash], ['albums', 0, '#albums']);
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
  assert.deepEqual([place(), history.at, history.location.hash], ['albums', 0, '#albums']);
});

test('the trash leads back to where it was opened, and other addresses to all photos', async () => {
  visit('#albums');
  openAll();
  openTrash();
  assert.equal(place(), 'trash');
  closePlace();
  await settle();
  assert.equal(place(), 'all');
  for (const hash of ['', '#album=something', '#something']) {
    visit(hash);
    assert.equal(place(), 'all');
  }
});

/** The album that gets more photos, whether someone selects, and what the address says. */
const adding = () => {
  const { addingTo, isSelecting } = address.get();
  return [place(), addingTo, isSelecting];
};
const ADD = `#album=${B}/add`;

test('adding photos to an album is a step over it, and every way out leads back there', async () => {
  const history = visit('#albums');
  // Only an open album can get some.
  startAdding();
  assert.deepEqual(adding(), ['albums', null, false]);
  openAlbum(B);
  for (const goBack of [stopSelecting, () => history.go(-1)]) {
    startAdding();
    startAdding();
    // They are chosen from all photos.
    assert.deepEqual(adding(), ['all', B, true]);
    assert.deepEqual([history.at, history.location.hash], [2, ADD]);
    assert.equal(startSelecting(), false);
    goBack();
    if (goBack === stopSelecting) {
      // What is done next is already about the album. Pressing it twice does no harm.
      assert.deepEqual(adding(), [B, null, false]);
      stopSelecting();
    }
    await settle();
    assert.deepEqual(adding(), [B, null, false]);
    assert.deepEqual([history.at, history.location.hash], [1, `#album=${B}`]);
  }
  closePlace();
  await settle();
  assert.equal(place(), 'albums');
});

test('after a reload someone still adds photos to the same album', async () => {
  const history = visit(`#album=${B}`);
  startAdding();
  address.set({ isSelecting: false, addingTo: null });
  history.dispatchEvent(new Event('popstate'));
  assert.deepEqual(adding(), ['all', B, true]);
  stopSelecting();
  await settle();
  assert.deepEqual([adding(), history.at], [[B, null, false], 0]);

  // Opened with that address, there is no album behind it.
  const other = visit(ADD);
  assert.deepEqual(adding(), ['all', B, true]);
  stopSelecting();
  await settle();
  assert.deepEqual([adding(), other.at], [[B, null, false], 0]);
  assert.equal(other.location.hash, `#album=${B}`);
});

test('leaving an album takes effect at once, so nothing says that it is gone', async () => {
  visit('#albums');
  openAlbum(B);
  closePlace();
  assert.equal(place(), 'albums');
  await settle();
  assert.equal(place(), 'albums');
});

test('an album that goes away takes the open photo or the selection with it', async () => {
  for (const start of [() => {}, () => openPhoto(A), () => void startSelecting()]) {
    const history = visit('#albums');
    openAlbum(B);
    start();
    leaveAlbum();
    // At once, or the page would say that the album is gone.
    assert.deepEqual(
      [place(), address.get().photo, address.get().isSelecting],
      ['albums', null, false],
    );
    await settle();
    await settle();
    assert.deepEqual([place(), history.at, history.location.hash], ['albums', 0, '#albums']);
  }
  // Nothing is behind these.
  for (const hash of [`#album=${B}`, `#album=${B}/photo=${A}`]) {
    const history = visit(hash);
    leaveAlbum();
    await settle();
    assert.deepEqual([place(), address.get().photo, history.at], ['albums', null, 0]);
  }
});
