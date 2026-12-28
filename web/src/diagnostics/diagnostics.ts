// The diagnostic records of this page. No decisions here, because unit tests
// replace all of it.
import {
  type Commit,
  DIAGNOSTICS_PATH,
  describeSender,
  shorten,
  type ShortId,
} from '../../../shared/diagnostics.ts';
import { cloud, json, nameSender, trySend } from '../cloud/api.ts';
import { isListKept } from '../library/list-kept.ts';
import { me } from '../me.ts';
import { clock, onHide } from '../page.ts';
import { createBegin } from './operation.ts';
import { Recorder, whoseRecords } from './recorder.ts';
import { recordStore } from './store.ts';

const PATIENCE_MS = 15_000;
const commit = __COMMIT__ as Commit;

/** There is one for the page. */
export const recorder = new Recorder({
  ...{ store: recordStore, clock, me, commit, onHide },
  whose: () => whoseRecords(cloud.get().state, isListKept(), __HAS_LIBRARY__),
  onChange: (work) => {
    addEventListener('online', work);
    let { state, expired } = cloud.get();
    cloud.subscribe(() => {
      const now = cloud.get();
      const isNew = now.state !== state || now.expired !== expired;
      ({ state, expired } = now);
      if (isNew) work();
    });
  },
  // The browser finishes it when the page closes.
  send: (batch) =>
    trySend(DIAGNOSTICS_PATH, {
      ...json(batch),
      keepalive: true,
      signal: AbortSignal.timeout(PATIENCE_MS),
    }),
  whenAlone: (work) =>
    navigator.locks.request('anthotype-diagnostics', { ifAvailable: true }, async (lock) => {
      if (lock) await work();
      return lock !== null;
    }),
});
export const begin = createBegin(recorder.record, clock);
const device = shorten<ShortId>(me.device);
if (device) nameSender(describeSender({ device, on: me.kind, commit }));
