// Which photo is open is part of the address, so the back button of the
// browser or the phone closes it. The part after `#` stays in the browser.
//
// Going back closes the panel first, so there may be two entries in the
// history: the photo, and the photo with a panel. Both belong to one look at
// the photos. While it lasts, the photo that was shown last counts, whatever
// an older entry says.
//
// Selecting photos of the grid has an entry as well, with the same address.
// Choosing photos for an album is a selection over that album, with an address
// of its own, so it is still there when a phone loads the page again.
//
// All photos, each album and the trash have a grid of their own. The page can
// begin with any of them, see last-place.ts. The albums are otherwise opened
// from their list, so going back leads there.
import { Store, useStore } from '../store.ts';

const ALBUMS = '#albums';
const ALL = '#all';
const TRASH = '#trash';
const ALBUM = '#album=';
/** Links to photos are older than albums, so these say nothing of the place. */
const PHOTO = '#photo=';
const PHOTO_IN_PLACE = '/photo=';
/** After the address of an album. */
const ADD = '/add';
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** What is open next to the photo. `edit` takes the whole screen. */
export type Panel = 'info' | 'albums' | 'original' | 'edit';
/** Where the page can begin: all photos, the list of the albums, or the id of one. */
export type Place = 'all' | 'albums' | (string & {});
interface Address {
  /** The id of the open photo. */
  photo: string | null;
  panel: Panel | null;
  /** Someone selects photos of the grid. Never together with an open photo. */
  isSelecting: boolean;
  // Where someone is, also while a photo is open. Without any of these, it is
  // the grid of all photos.
  isInTrash: boolean;
  /** The list of the albums. No photo can be open there. */
  isInAlbums: boolean;
  /** The id of the open album. */
  album: string | null;
  /**
   * The id of the album for which someone chooses photos. That is a selection in
   * the grid of all photos.
   */
  addingTo: string | null;
}
/** What the history keeps with a place that was opened from another one. */
interface PlaceEntry {
  overLibrary: true;
}
/** What the history keeps while someone selects. */
interface SelectionEntry {
  selecting: true;
}
/** What the history keeps with an open photo. */
interface Entry {
  look: string;
  /** False when the page was opened with this photo. Then no grid is behind it. */
  overGrid: boolean;
  panel: Panel | null;
}

export const address = new Store<Address>({
  ...{ photo: null, panel: null, isSelecting: false },
  ...{ isInTrash: false, isInAlbums: false, album: null, addingTo: null },
});
export const useOpenPhoto = () => useStore(address, ({ photo }) => photo);
export const useIsInTrash = () => useStore(address, ({ isInTrash }) => isInTrash);
export const useIsInAlbums = () => useStore(address, ({ isInAlbums }) => isInAlbums);
export const useOpenAlbum = () => useStore(address, ({ album }) => album);
export const useAddingTo = () => useStore(address, ({ addingTo }) => addingTo);
export const useOpenPanel = () => useStore(address, ({ panel }) => panel);

/** Safari allows 100 changes in 30 seconds. Someone who holds a key needs more. */
const WRITE_MS = 400;
let written = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The browser goes back a moment later. Until then, going back again could leave the page. */
let isGoingBack = false;
let isLeaving = false;
let isLeavingAlbum = false;

const readEntry = () => history.state as Partial<Entry & SelectionEntry & PlaceEntry> | null;
interface Hash {
  /** All photos when the address names none. */
  place: string;
  isNamed: boolean;
  photo: string | null;
  album: string | null;
  addingTo: string | null;
}
function readHash(): Hash {
  const { hash } = location;
  const isPhoto = hash.startsWith(PHOTO);
  const [start = '', id = ''] = isPhoto
    ? [ALL, hash.slice(PHOTO.length)]
    : hash.split(PHOTO_IN_PLACE);
  const photo = ID.test(id) ? id : null;
  const album = start.startsWith(ALBUM) ? start.slice(ALBUM.length) : '';
  const none = { isNamed: true, album: null, addingTo: null };
  if (ID.test(album)) return { ...none, place: start, photo, album };
  const addingTo = album.endsWith(ADD) ? album.slice(0, -ADD.length) : '';
  if (ID.test(addingTo)) return { ...none, place: start, photo: null, addingTo };
  if (start === TRASH || start === ALL) return { ...none, place: start, photo };
  const isNamed = start === ALBUMS;
  return { ...none, isNamed, place: isNamed ? ALBUMS : ALL, photo: null };
}
const pathOf = (photo: string): string => {
  const { place } = readHash();
  return place === TRASH || place.startsWith(ALBUM)
    ? place + PHOTO_IN_PLACE + photo
    : PHOTO + photo;
};
const pathTo = (place: string): string => location.pathname + location.search + place;
/** The grid that is shown. */
const withoutPhoto = () => pathTo(readHash().place);
let look: string | undefined;

function update(): void {
  isGoingBack = false;
  if (isLeaving) {
    isLeaving = false;
    history.replaceState(null, '', withoutPhoto());
  }
  const entry = readEntry();
  const { place, album, addingTo, photo: open } = readHash();
  let photo = open;
  if (photo && !entry?.look) {
    // A link, or someone has changed the address by hand.
    const first: Entry = { look: crypto.randomUUID(), overGrid: false, panel: null };
    history.replaceState(first, '');
  }
  const last = address.get().photo;
  if (photo && last && entry?.look === look) photo = last;
  look = photo ? readEntry()?.look : undefined;
  address.set({
    photo,
    panel: (photo && readEntry()?.panel) || null,
    isSelecting: !photo && (addingTo !== null || readEntry()?.selecting === true),
    ...{ isInTrash: place === TRASH, isInAlbums: place === ALBUMS, album, addingTo },
  });
  write();
  if (isLeavingAlbum) {
    isLeavingAlbum = false;
    if (album !== null) closePlace();
  }
}

/** Puts the photo that is open into the address. */
function write(): void {
  clearTimeout(timer);
  const { photo } = address.get();
  if (!photo || photo === readHash().photo || readEntry()?.look !== look) return;
  written = performance.now();
  history.replaceState(history.state, '', pathOf(photo));
}

/** Call it once, after the link for a new device has been taken out of the address. */
export function followAddress(): void {
  update();
  // Also fires when someone changes the address by hand.
  addEventListener('popstate', update);
  addEventListener('pagehide', write);
}

/** Whether the address says where to begin. */
export const isPlaceNamed = (): boolean => readHash().isNamed;
/** Instead of what is open. */
export function openAtStart(place: Place): void {
  const start = place === 'all' ? ALL : place === 'albums' ? ALBUMS : ALBUM + place;
  history.replaceState(null, '', pathTo(start));
  update();
}

function push(photo: string, entry: Entry): void {
  history.pushState(entry, '', pathOf(photo));
  ({ look } = entry);
  address.set({ photo, panel: entry.panel, isSelecting: false });
}

/** Over the grid. Going back returns to it. */
export function openPhoto(id: string): void {
  if (isGoingBack) return;
  push(id, { look: crypto.randomUUID(), overGrid: true, panel: null });
}

/** Another photo instead of the open one. Going back still returns to the grid. */
export function switchPhoto(id: string): void {
  address.set({ photo: id });
  clearTimeout(timer);
  timer = setTimeout(write, Math.max(0, written + WRITE_MS - performance.now()));
}

export function openPanel(panel: Panel): void {
  const { photo, panel: open } = address.get();
  const entry = readEntry();
  if (!photo || !entry?.look || isGoingBack || open === panel) return;
  write();
  const next: Entry = { look: entry.look, overGrid: entry.overGrid ?? false, panel };
  if (!open) return push(photo, next);
  history.replaceState(next, '');
  address.set({ panel });
}

function goBack(steps: number): void {
  isGoingBack = true;
  history.go(-steps);
}

/** Going back ends it. Returns false when that is not possible now. */
export function startSelecting(): boolean {
  const { photo, isSelecting, isInAlbums } = address.get();
  if (photo || isSelecting || isInAlbums || isGoingBack) return false;
  history.pushState({ selecting: true } satisfies SelectionEntry, '', withoutPhoto());
  address.set({ isSelecting: true });
  return true;
}
export function stopSelecting(): void {
  const { isSelecting, addingTo } = address.get();
  if (!isSelecting || isGoingBack) return;
  if (addingTo !== null && !readEntry()?.overLibrary) {
    // The page was opened with it, so the album is not behind it.
    history.replaceState(null, '', pathTo(ALBUM + addingTo));
    return update();
  }
  goBack(1);
  // Not a moment later, because what comes next may depend on it.
  address.set({ isSelecting: false, album: addingTo ?? address.get().album, addingTo: null });
}

/** Over the place where someone is. Going back returns to it. */
function openPlace(place: string): void {
  const { photo, isSelecting } = address.get();
  if (photo || isSelecting || readHash().place === place || isGoingBack) return;
  history.pushState({ overLibrary: true } satisfies PlaceEntry, '', pathTo(place));
  update();
}
export const openAll = (): void => openPlace(ALL);
export const openTrash = (): void => openPlace(TRASH);
export const openAlbum = (id: string): void => openPlace(ALBUM + id);
/** Chooses photos for the open album. `stopSelecting` goes back to it. */
export function startAdding(): void {
  const { album } = address.get();
  if (album !== null) openPlace(ALBUM + album + ADD);
}
/** The button that goes back from there, to the albums. */
export function closePlace(): void {
  const { photo, isSelecting, album } = address.get();
  if (photo || isSelecting || readHash().place === ALBUMS || isGoingBack) return;
  if (readEntry()?.overLibrary) {
    goBack(1);
    // Albums are only opened from there. Not a moment later, because this one
    // may be about to be deleted.
    if (album !== null) address.set({ album: null, isInAlbums: true });
    return;
  }
  history.replaceState(null, '', pathTo(ALBUMS));
  update();
}

/** Like the back button of the browser: first the panel, then the photo. */
export function closeNext(): void {
  if (isGoingBack) return;
  if (address.get().panel) goBack(1);
  else closePhoto();
}

/** The same button closes it, and the other one replaces it. */
export const togglePanel = (panel: Panel): void =>
  address.get().panel === panel ? closeNext() : openPanel(panel);

/** Together with the panel. */
export function closePhoto(): void {
  if (isGoingBack) return;
  const { photo, panel } = address.get();
  if (!photo) return;
  const panels = panel ? 1 : 0;
  if (readEntry()?.overGrid) goBack(panels + 1);
  else {
    // A page that was opened with a photo has no grid behind it.
    isLeaving = true;
    if (!panels) return update();
    goBack(panels);
  }
  // Not a moment later, because the photo may be about to leave the list.
  address.set({ photo: null, panel: null });
}

/** Because the open album is about to be gone, with whatever is open in it. */
export function leaveAlbum(): void {
  if (address.get().photo) closePhoto();
  else stopSelecting();
  if (!isGoingBack) return closePlace();
  isLeavingAlbum = true;
  // Not a moment later, or the page would say that the album is gone.
  address.set({ album: null, isInAlbums: true });
}
