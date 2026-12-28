// What the sync needs from the browser. No decisions here, because unit tests
// replace all of it.
import { cloud, tryApi, trySend } from '../cloud/api.ts';
import { openRecords } from '../device/records.ts';
import { tryHoldNow } from '../device/surroundings.ts';
import { library } from '../library/library.ts';
import { me } from '../me.ts';
import { clock, onHide } from '../page.ts';
import { openPictures } from './pictures.ts';
import { syncing } from './status.ts';
import type { SyncMessage, SyncSurroundings } from './syncer.ts';

/** A slow phone sends half a megabyte in less than that. */
const PATIENCE_MS = 60_000;
/** Bytes in a millisecond. Pictures are larger, and get more time. */
const SLOWEST = 10;

const channel = new BroadcastChannel('anthotype-sync');

export const surroundings: SyncSurroundings = {
  ...{ status: syncing, me, clock, tryHold: tryHoldNow, ask: tryApi },
  // Its own, so that it also hears of the changes in this tab.
  records: openRecords(),
  pictures: openPictures(),
  onPicture: () => void library.refreshAgain(),
  isHidden: () => document.visibilityState === 'hidden',
  onHide,
  send: (path, init) => {
    const size = init?.body instanceof Blob ? init.body.size : 0;
    const signal = AbortSignal.timeout(PATIENCE_MS + size / SLOWEST);
    return trySend(path, { ...init, signal });
  },
  lead: (work, onLost) => {
    let isWaiting = false;
    const request = (options: LockOptions) =>
      navigator.locks
        .request('anthotype-syncing', options, () => {
          isWaiting = false;
          work();
          // Until the tab is closed, or another one takes it.
          return new Promise<never>(() => {});
        })
        .catch(() => {
          onLost();
          // When the other one is closed, this may be the last one.
          if (!isWaiting) wait();
        });
    const wait = () => {
      isWaiting = true;
      void request({});
    };
    return () => void request({ steal: true });
  },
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
