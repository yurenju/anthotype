// What the sync needs from the browser. No decisions here, because unit tests
// replace all of it.
import { cloud, tryApi, trySend } from '../cloud/api.ts';
import { openRecords } from '../device/records.ts';
import { tryHoldNow } from '../device/surroundings.ts';
import { begin, recorder } from '../diagnostics/diagnostics.ts';
import { known } from '../library/known.ts';
import { library } from '../library/library.ts';
import { me } from '../me.ts';
import { clock, onHide } from '../page.ts';
import { createLead } from './lead.ts';
import { openPictures } from './pictures.ts';
import { syncing } from './status.ts';
import type { SyncMessage, SyncSurroundings } from './syncer.ts';

/** For an answer with many steps, on a slow phone. */
const PATIENCE_MS = 60_000;
/**
 * For what this device sends. A phone that comes back to another network may
 * wait for an answer that never comes, and nothing else is sent meanwhile.
 */
const SENDING_MS = 15_000;
/** Bytes in a millisecond. What is large gets more time. */
const SLOWEST = 10;

const channel = new BroadcastChannel('anthotype-sync');

export const surroundings: SyncSurroundings = {
  ...{ status: syncing, me, clock, tryHold: tryHoldNow, ask: tryApi },
  ...{ begin, record: recorder.record },
  // Its own, so that it also hears of the changes in this tab.
  records: openRecords(),
  pictures: openPictures(),
  onPicture: (id) => {
    void library.refreshAgain();
    void known.renew(id);
  },
  isHidden: () => document.visibilityState === 'hidden',
  onHide,
  send: (path, init) => {
    const body = init?.body;
    const size = body instanceof Blob ? body.size : typeof body === 'string' ? body.length : 0;
    const signal = AbortSignal.timeout(body ? SENDING_MS + size / SLOWEST : PATIENCE_MS);
    return trySend(path, { ...init, signal });
  },
  lead: (work, onLost) => createLead(navigator.locks, 'anthotype-syncing', work, onLost),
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
