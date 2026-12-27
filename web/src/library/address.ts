// Which photo is open is part of the address, so the back button of the
// browser or the phone closes it. The part after `#` stays in the browser.
import { Store, useStore } from '../store.ts';

const PHOTO = '#photo=';

const read = () => ({
  photo: location.hash.startsWith(PHOTO) ? location.hash.slice(PHOTO.length) : null,
});
/** `photo` is the id of the open photo. */
export const address = new Store<{ photo: string | null }>({ photo: null });
export const useOpenPhoto = () => useStore(address, ({ photo }) => photo);

const update = () => address.set(read());

/** Call it once, after the link for a new device has been taken out of the address. */
export function followAddress(): void {
  update();
  // Also fires when someone changes the address by hand.
  addEventListener('popstate', update);
}

const withoutPhoto = () => location.pathname + location.search;

/** Over the grid. Going back returns to it. */
export function openPhoto(id: string): void {
  history.pushState({ overGrid: true }, '', PHOTO + id);
  update();
}

/** Another photo instead of the open one. Going back still returns to the grid. */
export function switchPhoto(id: string): void {
  history.replaceState(history.state, '', PHOTO + id);
  update();
}

export function closePhoto(): void {
  // Like the back button. But a page that was opened with a photo has no grid
  // behind it.
  if ((history.state as { overGrid?: boolean } | null)?.overGrid) return history.back();
  history.replaceState(null, '', withoutPhoto());
  update();
}
