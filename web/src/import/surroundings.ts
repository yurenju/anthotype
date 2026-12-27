// What the uploader needs from the browser. No decisions here, because unit
// tests replace all of it.
import { tryApi, trySend } from '../cloud/api.ts';
import { removeCopy, tryOpenCopy } from './copies.ts';
import { tryMakeImages } from './image-maker.ts';
import { queue } from './queue.ts';
import type { Surroundings } from './uploader.ts';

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

export const browser: Surroundings = {
  queue,
  tryOpenCopy,
  removeCopy,
  tryMakeImages,
  digest: async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes)),
  tryApi,
  isOnline: async () => (await trySend('/api/login')).ok,
  storage: localStorage,
  watchLeaving,
  clock: {
    now: () => Date.now(),
    after: (ms, work) => {
      const timer = setTimeout(work, ms);
      return () => clearTimeout(timer);
    },
  },
};
