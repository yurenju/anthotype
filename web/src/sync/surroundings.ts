// What the sync needs from the browser. No decisions here, because unit tests
// replace all of it.
import { cloud, tryApi, trySend } from '../cloud/api.ts';
import { openRecords } from '../device/records.ts';
import { browser } from '../device/surroundings.ts';
import { me } from '../me.ts';
import { clock } from '../page.ts';
import { syncing } from './status.ts';
import type { SyncMessage, SyncSurroundings } from './syncer.ts';

/** A slow phone sends half a megabyte in less than that. */
const PATIENCE_MS = 60_000;

const channel = new BroadcastChannel('anthotype-sync');

export const surroundings: SyncSurroundings = {
  ...{ status: syncing, me, clock, tryHold: browser.tryHold, ask: tryApi },
  // Its own, so that it also hears of the changes in this tab.
  records: openRecords(),
  send: (path, init) => trySend(path, { ...init, signal: AbortSignal.timeout(PATIENCE_MS) }),
  isLoggedOut: () => {
    const { state } = cloud.get();
    // Null when the Worker has not answered yet. Then the answer to this says it.
    return state !== null && state !== 'logged-in';
  },
  lead: (work) =>
    void navigator.locks
      .request('anthotype-syncing', () => {
        work();
        // Until the tab is closed.
        return new Promise<never>(() => {});
      })
      .catch(console.warn),
  channel: {
    post: (message) => channel.postMessage(message),
    listen: (work) => channel.addEventListener('message', ({ data }) => work(data as SyncMessage)),
  },
  onReturn: (work) => {
    addEventListener('online', work);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') work();
    });
    const isIn = () => cloud.get().state === 'logged-in' && !cloud.get().expired;
    let wasIn = isIn();
    cloud.subscribe(() => {
      if (isIn() && !wasIn) work();
      wasIn = isIn();
    });
  },
};
