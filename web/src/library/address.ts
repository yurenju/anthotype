// Which photo is open is part of the address, so the back button of the
// browser or the phone closes it. The part after `#` stays in the browser.
//
// Going back closes the panel first, so there may be two entries in the
// history: the photo, and the photo with a panel. Both belong to one look at
// the photos. While it lasts, the photo that was shown last counts, whatever
// an older entry says.
//
// Selecting photos of the grid has an entry as well, with the same address.
// The trash has a grid of its own, and its photos have addresses of their own.
import { Store, useStore } from '../store.ts';

const TRASH = '#trash';
const PHOTO = '#photo=';
const PHOTO_IN_TRASH = `${TRASH}/photo=`;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** What is open next to the photo. `edit` takes the whole screen. */
export type Panel = 'info' | 'original' | 'edit';
interface Address {
  /** The id of the open photo. */
  photo: string | null;
  panel: Panel | null;
  /** Someone selects photos of the grid. Never together with an open photo. */
  isSelecting: boolean;
  /** The trash is shown instead of the library. */
  isInTrash: boolean;
}
/** What the history keeps when the library is behind the trash. */
interface TrashEntry {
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
  ...{ photo: null, panel: null, isSelecting: false, isInTrash: false },
});
export const useOpenPhoto = () => useStore(address, ({ photo }) => photo);
export const useIsInTrash = () => useStore(address, ({ isInTrash }) => isInTrash);
export const useOpenPanel = () => useStore(address, ({ panel }) => panel);

/** Safari allows 100 changes in 30 seconds. Someone who holds a key needs more. */
const WRITE_MS = 400;
let written = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The browser goes back a moment later. Until then, going back again could leave the page. */
let isGoingBack = false;
let isLeaving = false;

const readEntry = () => history.state as Partial<Entry & SelectionEntry & TrashEntry> | null;
const readPhoto = () => {
  const { hash } = location;
  const start = [PHOTO, PHOTO_IN_TRASH].find((start) => hash.startsWith(start));
  const id = start ? hash.slice(start.length) : '';
  return ID.test(id) ? id : null;
};
const isTrash = () => location.hash === TRASH || location.hash.startsWith(PHOTO_IN_TRASH);
const pathOf = (photo: string) => (isTrash() ? PHOTO_IN_TRASH : PHOTO) + photo;
const libraryPath = () => location.pathname + location.search;
/** The grid that is shown. */
const withoutPhoto = () => libraryPath() + (isTrash() ? TRASH : '');
let look: string | undefined;

function update(): void {
  isGoingBack = false;
  if (isLeaving) {
    isLeaving = false;
    history.replaceState(null, '', withoutPhoto());
  }
  const entry = readEntry();
  let photo = readPhoto();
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
    isSelecting: !photo && readEntry()?.selecting === true,
    isInTrash: isTrash(),
  });
  write();
}

/** Puts the photo that is open into the address. */
function write(): void {
  clearTimeout(timer);
  const { photo } = address.get();
  if (!photo || photo === readPhoto() || readEntry()?.look !== look) return;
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
  const { photo, isSelecting } = address.get();
  if (photo || isSelecting || isGoingBack) return false;
  history.pushState({ selecting: true } satisfies SelectionEntry, '', withoutPhoto());
  address.set({ isSelecting: true });
  return true;
}
export function stopSelecting(): void {
  if (!address.get().isSelecting || isGoingBack) return;
  goBack(1);
  // Not a moment later, because what comes next may depend on it.
  address.set({ isSelecting: false });
}

/** Over the library. Going back returns to it. */
export function openTrash(): void {
  const { photo, isSelecting, isInTrash } = address.get();
  if (photo || isSelecting || isInTrash || isGoingBack) return;
  history.pushState({ overLibrary: true } satisfies TrashEntry, '', libraryPath() + TRASH);
  address.set({ isInTrash: true });
}
export function closeTrash(): void {
  const { photo, isSelecting, isInTrash } = address.get();
  if (photo || isSelecting || !isInTrash || isGoingBack) return;
  if (readEntry()?.overLibrary) return goBack(1);
  history.replaceState(null, '', libraryPath());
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
