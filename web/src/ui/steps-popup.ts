// The steps on a phone. A note over the photo can open them too.
import { Store } from '../store.ts';

export const stepsPopup = new Store<{ open: boolean }>({ open: false });

/** Wherever they are on this screen. */
export function showSteps(): void {
  // On a computer, they are always there.
  const shown = document.querySelector<HTMLElement>('#steps [aria-current]');
  if (shown) shown.focus();
  else stepsPopup.set({ open: true });
}
