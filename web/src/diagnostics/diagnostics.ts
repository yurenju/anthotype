// The diagnostic records of this page. No decisions here, because unit tests
// replace all of it.
import {
  type Commit,
  type DiagnosticBatch,
  DIAGNOSTICS_PATH,
  describeSender,
  shorten,
  type ShortId,
} from '../../../shared/diagnostics.ts';
import { AppError } from '../../../shared/errors.ts';
import { failed } from '../../../shared/result.ts';
import { cloud, json, nameSender, trySend } from '../cloud/api.ts';
import { type Recent, describeSyncState } from '../diagnostics.ts';
import { isListKept, LIST_KEPT } from '../library/list-kept.ts';
import { me } from '../me.ts';
import { clock, onHide } from '../page.ts';
import { syncing } from '../sync/status.ts';
import { createBugRecorder } from './bugs.ts';
import { createBegin } from './operation.ts';
import { Recorder, whoseRecords } from './recorder.ts';
import { recordStore } from './store.ts';

const PATIENCE_MS = 15_000;
const commit = __COMMIT__ as Commit;

const NO_SERVER = { code: 'CLOUD_UNAVAILABLE', stage: 'diagnostics', message: '' } as const;

/** The browser finishes it when the page closes. */
const trySendRecords = (batch: DiagnosticBatch) =>
  trySend(DIAGNOSTICS_PATH, {
    ...json(batch),
    keepalive: true,
    signal: AbortSignal.timeout(PATIENCE_MS),
  });

/** Of the page: whether it asks the server who it is. */
let willAsk = true;
const whose = () => whoseRecords(cloud.get().state, isListKept(), __HAS_LIBRARY__, willAsk);

/** There is one for the page. */
export const recorder = new Recorder({
  ...{ store: recordStore, clock, me, commit, onHide },
  whose,
  onChange: (work) => {
    addEventListener('online', work);
    // Another tab has logged in or out. Without a key, all of it is gone.
    addEventListener('storage', ({ key }) => {
      if (key === LIST_KEPT || key === null) work();
    });
    let { state, expired } = cloud.get();
    cloud.subscribe(() => {
      const now = cloud.get();
      const isNew = now.state !== state || now.expired !== expired;
      ({ state, expired } = now);
      if (isNew) work();
    });
  },
  // GitHub Pages has no server, and its program does not even know the path.
  send: __HAS_LIBRARY__ ? trySendRecords : async () => failed(new AppError(NO_SERVER)),
  whenAlone: (work) =>
    navigator.locks.request('anthotype-diagnostics', { ifAvailable: true }, async (lock) => {
      if (lock) await work();
      return lock !== null;
    }),
});
export const begin = createBegin(recorder.record, clock);
export const recordBug = createBugRecorder(recorder.record, location.origin);

/** Once for the page. */
export function startDiagnostics(page: 'library' | 'edit'): void {
  willAsk = page === 'library';
  recorder.start();
  addEventListener('error', ({ error }) => recordBug(error));
  addEventListener('unhandledrejection', ({ reason }) => recordBug(reason));
}

/** What goes into copied diagnostics. */
export const collectRecent = async (): Promise<Recent> => ({
  records: await recorder.collect(),
  sync: describeSyncState(syncing.get()),
});
const device = shorten<ShortId>(me.device);
const sender = device && describeSender({ device, on: me.kind, commit });
// Cloudflare writes the headers of all requests down, also those of strangers.
nameSender(() => (sender && whose() === 'owner' ? sender : null));
