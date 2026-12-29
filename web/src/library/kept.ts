// The originals that this device keeps for photos of the library, for this
// page. No decisions here, see device/kept.ts.
import { trySend } from '../cloud/api.ts';
import { edited } from '../copies.ts';
import { KeptOriginals } from '../device/kept.ts';
import { openRecords } from '../device/records.ts';
import { takeOver, tryHoldNow } from '../device/surroundings.ts';
import { openPictures } from '../sync/pictures.ts';
import { library } from './library.ts';

/** Someone waits for the space, and can also go on without it. */
const PATIENCE_MS = 10_000;

export const kept = new KeptOriginals({
  // Its own, so that the rest of this page hears of the changes too.
  records: openRecords(),
  originals: edited,
  pictures: openPictures(),
  tryHold: tryHoldNow,
  takeOver,
  askForLibrary: async () => {
    await library.refreshAgain();
    return library.state.confirmed ? (library.shownAt?.library ?? null) : null;
  },
  send: (path, init) => trySend(path, { ...init, signal: AbortSignal.timeout(PATIENCE_MS) }),
});
