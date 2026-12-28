// What an import needs from the browser. No decisions here, because unit
// tests replace all of it.
import { tryApi, trySend } from '../cloud/api.ts';
import { uploads } from '../copies.ts';
import type { ChooserSurroundings } from './chooser.ts';
import type { CopierSurroundings } from './copier.ts';
import { prepareImages, tryMakeImages } from './image-maker.ts';
import type { Tabs } from './not-imported.ts';
import { queue } from './queue.ts';
import { measureSpace } from './space.ts';
import type { UploaderSurroundings } from './uploader.ts';

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

function watchLeaving(onChange: (isLeaving: boolean) => void): () => void {
  const leave = () => onChange(true);
  const change = () => onChange(document.visibilityState === 'hidden');
  addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', change);
  change();
  return () => {
    removeEventListener('pagehide', leave);
    document.removeEventListener('visibilitychange', change);
  };
}

const TAB = 'anthotype-tab:';
const tabs: Tabs = {
  storage: localStorage,
  keys: () => Object.keys(localStorage),
  join: (tab) => void navigator.locks.request(TAB + tab, () => new Promise(() => {})),
  whileAlone: (work) =>
    navigator.locks.request('anthotype-adopt', async () => {
      const { held = [], pending = [] } = await navigator.locks.query();
      const names = [...held, ...pending].map(({ name }) => name ?? '');
      const open = names.filter((name) => name.startsWith(TAB));
      work(new Set(open.map((name) => name.slice(TAB.length))));
    }),
  onLeave: (work) => addEventListener('pagehide', work),
};

const askBeforeClosing = (event: BeforeUnloadEvent) => event.preventDefault();

export const browser: UploaderSurroundings & CopierSurroundings & ChooserSurroundings = {
  queue,
  tryOpenCopy: uploads.tryOpen,
  removeCopy: uploads.remove,
  tryMakeImages,
  digest: async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes)),
  tryApi,
  isOnline: async () => (await trySend('/api/login')).ok,
  storage: localStorage,
  watchLeaving,
  onOnline: (work) => addEventListener('online', work),
  startSaveWorker: () =>
    new Worker(new URL('./save.worker.ts', import.meta.url), {
      type: 'module',
      name: uploads.name,
    }),
  whileCopying: uploads.whileCopying,
  holdPage: (isHeld) => {
    if (isHeld) addEventListener('beforeunload', askBeforeClosing);
    else removeEventListener('beforeunload', askBeforeClosing);
  },
  tabs,
  startScanWorker: () =>
    new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' }),
  prepareImages,
  measureSpace,
  history: {
    push: (onBack) => {
      history.pushState({ ...history.state, importing: true }, '');
      addEventListener('popstate', onBack, { once: true });
    },
    back: () => history.back(),
  },
  clock: {
    now: () => Date.now(),
    after: (ms, work) => {
      const timer = setTimeout(work, ms);
      return () => clearTimeout(timer);
    },
  },
};
