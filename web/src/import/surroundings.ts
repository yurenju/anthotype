// What an import needs from the browser. No decisions here, because unit
// tests replace all of it.
import { tryApi, trySend } from '../cloud/api.ts';
import { uploads } from '../copies.ts';
import { begin } from '../diagnostics/diagnostics.ts';
import { kept } from '../library/kept.ts';
import { clock, createHold } from '../page.ts';
import { digest } from '../shrink.ts';
import type { ChooserSurroundings } from './chooser.ts';
import type { CopierSurroundings } from './copier.ts';
import { prepareImages, tryMakeImages } from './image-maker.ts';
import type { Tabs } from './not-imported.ts';
import { queue } from './queue.ts';
import { measureSpace, measureWithClearable } from './space.ts';
import type { UploaderSurroundings } from './uploader.ts';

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

export const browser: UploaderSurroundings & CopierSurroundings & ChooserSurroundings = {
  queue,
  tryOpenCopy: uploads.tryOpen,
  removeCopy: uploads.remove,
  tryMakeImages,
  digest,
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
  holdPage: createHold(),
  tabs,
  startScanWorker: () =>
    new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' }),
  prepareImages,
  measureSpace: (wanted, signal) =>
    measureWithClearable((bytes) => measureSpace(uploads, bytes, signal), kept.measure, wanted),
  makeRoom: kept.makeRoom,
  history: {
    push: (onBack) => {
      history.pushState({ ...history.state, importing: true }, '');
      addEventListener('popstate', onBack, { once: true });
    },
    back: () => history.back(),
  },
  clock,
  begin,
};
