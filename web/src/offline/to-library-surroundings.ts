// What `ToLibrary` needs from the browser and this page. No decisions here.
// Only the build with a library has it.
import { device, editor } from '../app.ts';
import { clock } from '../page.ts';
import { browser as offlineBrowser } from './surroundings.ts';
import type { ToLibrarySurroundings } from './to-library.ts';

function isFree(): boolean {
  const { open, busy, question, picks, deletion, waiting } = device.state;
  const { photo, busy: isLoading } = editor.state;
  const isOpen = open !== null || photo !== null;
  // Until they are gone, deleted photos can come back.
  return !isOpen && !busy && !isLoading && !question && !picks && !deletion && waiting === null;
}

export const browser: ToLibrarySurroundings = {
  isReachable: async (signal) => {
    if (!navigator.onLine) return false;
    const response = await fetch('./api/login', { signal });
    // Not the page of a hotel that wants a login first.
    const { state } = (await response.json()) as { state?: unknown };
    return response.ok && typeof state === 'string';
  },
  keepPage: async () => offlineBrowser.workers?.register(),
  go: () => location.replace('./'),
  isFree,
  onChange: (work) => {
    addEventListener('online', work);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') work();
    });
    let wasFree = isFree();
    device.store.subscribe(() => {
      const isFreeNow = isFree();
      if (isFreeNow && !wasFree) work();
      wasFree = isFreeNow;
    });
  },
  clock,
};
