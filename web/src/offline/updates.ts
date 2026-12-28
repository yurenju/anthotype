// New versions of the library, for this page. No decisions here, because unit
// tests replace all of it.
import { clock } from '../page.ts';
import { useStore } from '../store.ts';
import { isProgramCache } from './files.ts';
import { holdings } from './holding.ts';
import { browser as offlineBrowser } from './surroundings.ts';
import { type TabMessage, Updater, type UpdateState } from './updater.ts';

const PATIENCE_MS = 10_000;
/** In the storage of this tab. */
const NOTE = 'updated-to';

async function readLatest(): Promise<string | null> {
  try {
    const response = await fetch('./version.json', {
      cache: 'no-store',
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    // Not the page of a hotel that wants a login first.
    const { commit } = (await response.json()) as { commit?: unknown };
    return response.ok && typeof commit === 'string' ? commit : null;
  } catch (thrown) {
    console.warn(thrown);
    return null;
  }
}

/** Of the library, and of the edit page that was there before. */
async function clearProgram(): Promise<void> {
  const folder = new URL('./', location.href).href;
  const all = (await navigator.serviceWorker?.getRegistrations()) ?? [];
  const mine = all.filter(({ scope }) => [folder, `${folder}edit`].includes(scope));
  await Promise.all(mine.map((registration) => registration.unregister()));
  const names = (await caches.keys()).filter((name) => isProgramCache(name, folder));
  await Promise.all(names.map((name) => caches.delete(name)));
}

const channel = new BroadcastChannel('anthotype-update');

/** There is one for the page. */
export const updater = new Updater({
  commit: __COMMIT__,
  readLatest,
  workers: offlineBrowser.workers,
  look: holdings.look,
  tabs: {
    post: (message) => channel.postMessage(message),
    onMessage: (work) =>
      channel.addEventListener('message', ({ data }: MessageEvent<TabMessage>) => work(data)),
  },
  onReturn: (work) => {
    addEventListener('online', work);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') work();
    });
  },
  onSwitched: (work) => {
    const { serviceWorker } = navigator;
    // The first worker of all brings no other version.
    let hadOne = Boolean(serviceWorker?.controller);
    serviceWorker?.addEventListener('controllerchange', () => {
      if (hadOne) work();
      hadOne = true;
    });
  },
  clearProgram,
  leaveNote: (commit) => {
    try {
      sessionStorage.setItem(NOTE, commit);
    } catch (thrown) {
      console.warn(thrown);
    }
  },
  takeNote: () => {
    try {
      const note = sessionStorage.getItem(NOTE);
      sessionStorage.removeItem(NOTE);
      return note;
    } catch {
      return null;
    }
  },
  reload: () => location.reload(),
  newId: () => crypto.randomUUID(),
  clock,
});
export const useUpdate = <S>(select: (state: UpdateState) => S): S =>
  useStore(updater.store, select);
