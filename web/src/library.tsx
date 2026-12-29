// The page behind the login. It must not load the engine or the decoder, which
// are several MB.
import './global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { albumOutbox, albums, describeAlbumsHolding } from './albums/this-page.ts';
import { recordBug, startDiagnostics } from './diagnostics/diagnostics.ts';
import { withImporter } from './import/load.ts';
import { imports } from './import/status.ts';
import { followAddress } from './library/address.ts';
import { editing } from './library/edit-status.ts';
import { describeImportHolding } from './library/holding.ts';
import { showWaitingLooks } from './library/known-photos.ts';
import { known } from './library/known.ts';
import { lastPlace } from './library/last-place.ts';
import { library } from './library/library.ts';
import { looks } from './library/looks.ts';
import { previews } from './library/previews.ts';
import { shown } from './library/showing.ts';
import { holdings } from './offline/holding.ts';
import { browser as offlineBrowser } from './offline/surroundings.ts';
import { offline } from './offline/this-page.ts';
import { updater } from './offline/updates.ts';
import { describeOutboxHolding, outbox } from './outbox/this-page.ts';
import { openPictures } from './sync/pictures.ts';
import { syncing } from './sync/status.ts';
import { CrashGuard } from './ui/CrashGuard.tsx';
import { Library } from './ui/library/Library.tsx';
import { LoginGate } from './ui/login/LoginGate.tsx';

// At once, because browsers only say once that the page can be installed.
offline.connect(offlineBrowser);
// Not later, because then there may be something to lose. Nothing else starts
// in a page that is about to be loaded again.
if (await offline.switchToNewVersion()) await new Promise(() => {});

/** For browser tests. */
const api = {
  getState: () => {
    const { list, missing, error, local, trash } = library.state;
    return {
      photos: list?.length ?? null,
      shown: shown.state.list?.length ?? null,
      trash: trash.length,
      albums: albums.state.albums.size,
      /** The cloud does not have everything that was done about them here. */
      unsentAlbums: albumOutbox.countUnsent(),
      missing: missing.reduce((sum, [, photos]) => sum + photos, 0),
      error: error?.toJSON() ?? null,
      local: local.size,
      isRefreshing: library.isRefreshing,
      /** The large images that are kept, by the id of their photo. */
      previews: [...previews.store.get().opened].map(([id, { state, image }]) => ({
        id,
        state,
        hasImage: image !== null,
      })),
      imports: imports.get(),
    };
  },
  refresh: library.refresh,
  /** Whether the next visit needs no network, also to edit what is kept here. */
  isOfflineReady: async () => {
    await known.refresh();
    const { step, file } = editing.get();
    const isKept = step !== 'open' || file === null || (await known.isStored(file));
    return isKept && offline.state.files === 'ready';
  },
};
declare global {
  interface Window {
    __library: typeof api;
  }
}
window.__library = api;

/** If the thumbnails never arrive, an open photo may still be one of this device. */
const LONGEST_WAIT = 5000;
// Files from the last visit may wait for their upload. That comes after the
// first photos, or at once when there are none.
const whenReady = new Promise<void>((resolve) => {
  void library.afterFirstScreen.then(resolve);
  const stop = library.store.subscribe(() => {
    const { list } = library.state;
    if (!list) return;
    stop();
    if (list.length === 0) resolve();
    else setTimeout(resolve, LONGEST_WAIT);
  });
});
void whenReady.then(() => withImporter((importer) => importer.start()));
// The last visit may also have left steps that are only on this device.
void whenReady
  .then(() => import('./sync/sync.ts'))
  .then(({ syncer }) => {
    syncer.start();
    void showWaitingLooks(openPictures(), known, looks);
    // Without a network later, these photos can still be edited here.
    let edited = syncing.get().photos;
    void known.refresh();
    syncing.subscribe(() => {
      const { photos } = syncing.get();
      if (photos !== edited) void known.refresh();
      edited = photos;
    });
    // While someone edits a photo, what is known of it may be old.
    let wasEditing = false;
    editing.subscribe(() => {
      const isEditing = editing.get().step === 'open';
      if (wasEditing && !isEditing) void known.refresh();
      wasEditing = isEditing;
    });
    addEventListener('online', () => void known.refresh());
    let wasBusy = false;
    imports.subscribe(() => {
      const isBusy = imports.get().uploading?.busy ?? false;
      // Steps may have waited for exactly these photos.
      if (wasBusy && !isBusy) {
        syncer.lookAgain();
        void known.lookAgain();
      }
      wasBusy = isBusy;
    });
  }, console.warn);
// The same goes for marks.
void whenReady
  .then(() => import('./outbox/send.ts'))
  .then(({ sender }) => sender.start(), console.warn);
void whenReady
  .then(() => import('./albums/send.ts'))
  .then(({ sender }) => sender.start(), console.warn);
// So does deleting for good, which may have stopped in the middle.
void whenReady
  .then(() => import('./library/erasing-here.ts'))
  .then(({ start }) => start(), console.warn);
// Several MB for the next visit without a network, which nobody waits for.
void whenReady.then(() => offline.prepare()).then(() => updater.start());
holdings.add(() => describeImportHolding(imports.get()));
holdings.add(describeOutboxHolding);
holdings.add(describeAlbumsHolding);
updater.listen();

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing in index.html');
followAddress();
startDiagnostics('library');
// What was only said on this device belongs to the first list that is shown.
const own = Promise.all([outbox.start(), albumOutbox.start(), albums.start()]);
// Where the page begins depends on the albums that this device knows.
void library.start(own.then(() => lastPlace.start(albums.state.albums)));
// The list only goes away with a logout, which may have been in another tab.
let hadList = false;
library.store.subscribe(() => {
  const hasList = library.state.list !== null;
  if (hadList && !hasList) lastPlace.forget();
  hadList = hasList;
});
createRoot(root).render(
  <StrictMode>
    <CrashGuard text="雲端的照片不受影響，可以重新打開畫面。" onBug={recordBug}>
      <LoginGate>
        <Library />
      </LoginGate>
    </CrashGuard>
  </StrictMode>,
);
