import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  address,
  closePhoto,
  closePlace,
  leaveAlbum,
  openAlbum,
  openAll,
  openPhoto,
  openTrash,
  startAdding,
} from './address.ts';
import { LastPlace } from './last-place.ts';
import { visit } from './testing/history.ts';

const [PHOTO, TRIP, OTHER] = ['1', '2', '3'].map(
  (digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`,
) as [string, string, string];

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** One device, which stays the same while the page is opened again and again. */
function device() {
  let kept: string | null = null;
  let stop = () => {};
  return {
    /** From the icon, or with another address. */
    open: (albums: string[], hash = '') => {
      stop();
      const history = visit(hash);
      const last = new LastPlace({
        get: () => kept,
        set: (place) => {
          kept = place;
        },
      });
      stop = last.start(new Set(albums));
      return { history, last };
    },
  };
}

const place = () => {
  const { isInAlbums, album, isInTrash, addingTo } = address.get();
  return isInAlbums ? 'albums' : isInTrash ? 'trash' : (album ?? addingTo ?? 'all');
};

test('without any album it begins with all photos, wherever someone was', () => {
  const { open } = device();
  const { history } = open([]);
  assert.deepEqual([place(), history.location.hash, history.entries.length], ['all', '#all', 1]);
  // The arrow still leads to the albums.
  closePlace();
  assert.equal(place(), 'albums');
  open([]);
  assert.equal(place(), 'all');
});

test('with albums, a device that has kept nothing begins with the list of them', () => {
  const { history } = device().open([TRIP]);
  assert.deepEqual([place(), history.location.hash], ['albums', '#albums']);
});

test('it begins where someone was the last time', async () => {
  const { open } = device();
  const again = () => {
    open([TRIP, OTHER]);
    return place();
  };
  again();
  openAll();
  assert.equal(again(), 'all');
  closePlace();
  assert.equal(again(), 'albums');
  openAlbum(TRIP);
  assert.equal(again(), TRIP);
  // Nothing is behind it, and the arrow still leads to the albums.
  closePlace();
  await settle();
  assert.equal(again(), 'albums');
});

test('an open photo and choosing photos for an album count as the place below', () => {
  const { open } = device();
  open([TRIP], '#albums');
  openAlbum(TRIP);
  openPhoto(PHOTO);
  open([TRIP]);
  assert.deepEqual([place(), address.get().photo], [TRIP, null]);
  startAdding();
  assert.equal(address.get().addingTo, TRIP);
  open([TRIP]);
  assert.deepEqual([address.get().album, address.get().addingTo], [TRIP, null]);
  open([TRIP], `#photo=${PHOTO}`);
  open([TRIP]);
  assert.deepEqual([place(), address.get().photo], ['all', null]);
});

test('after the trash it begins where that was opened', () => {
  const { open } = device();
  open([TRIP], '#albums');
  openAll();
  openTrash();
  assert.equal(place(), 'trash');
  open([TRIP]);
  assert.equal(place(), 'all');
});

test('an album that is gone gives way to the others, or to all photos', async () => {
  const { open } = device();
  open([TRIP, OTHER], `#album=${TRIP}`);
  open([OTHER]);
  assert.equal(place(), 'albums');
  open([TRIP], `#album=${TRIP}`);
  open([]);
  assert.equal(place(), 'all');
  // Deleted here, it leads to the albums, and that is what counts.
  open([TRIP, OTHER], `#album=${TRIP}`);
  leaveAlbum();
  await settle();
  open([OTHER]);
  assert.equal(place(), 'albums');
});

test('an address that names a place counts more, also after a reload', async () => {
  const { open } = device();
  open([TRIP], `#album=${TRIP}`);
  const { history } = open([TRIP], `#photo=${PHOTO}`);
  assert.equal(address.get().photo, PHOTO);
  closePhoto();
  await settle();
  assert.deepEqual([place(), history.location.hash], ['all', '#all']);
  // Someone stays with the albums, even if there are none.
  open([], '#albums');
  assert.equal(place(), 'albums');
  open([TRIP], '#trash');
  assert.equal(place(), 'trash');
});

test('what makes no sense, in the address or on the device, does no harm', () => {
  const { open } = device();
  open([TRIP], '#albums');
  open([TRIP], '#album=something');
  assert.equal(place(), 'albums');
  const history = visit();
  new LastPlace({ get: () => 'something', set: () => {} }).start(new Set([TRIP]))();
  assert.deepEqual([place(), history.location.hash], ['albums', '#albums']);
});

test('a logout also forgets where another tab was', () => {
  let kept: string | null = null;
  const storage = {
    get: () => kept,
    set: (place: string) => {
      kept = place;
    },
  };
  visit('#all');
  const last = new LastPlace(storage);
  last.start(new Set([TRIP]));
  // The other tab has opened an album since.
  storage.set(TRIP);
  last.forget();
  assert.equal(kept, 'all');
});

test('after a logout it begins with all photos, also for the next login in the same page', () => {
  const { open } = device();
  const { last, history } = open([TRIP], `#album=${TRIP}`);
  last.forget();
  assert.deepEqual([place(), history.location.hash], ['all', '#all']);
  open([TRIP]);
  assert.equal(place(), 'all');
});
