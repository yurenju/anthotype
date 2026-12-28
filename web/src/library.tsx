// The page behind the login. It must not load the engine or the decoder, which
// are several MB.
import './global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { recordBug, startDiagnostics } from './diagnostics/diagnostics.ts';
import { withImporter } from './import/load.ts';
import { imports } from './import/status.ts';
import { followAddress } from './library/address.ts';
import { library } from './library/library.ts';
import { previews } from './library/previews.ts';
import { CrashGuard } from './ui/CrashGuard.tsx';
import { Library } from './ui/library/Library.tsx';
import { LoginGate } from './ui/login/LoginGate.tsx';

/** For browser tests. */
const api = {
  getState: () => {
    const { list, missing, error, local } = library.state;
    return {
      photos: list?.length ?? null,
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
    let wasBusy = false;
    imports.subscribe(() => {
      const isBusy = imports.get().uploading?.busy ?? false;
      // Steps may have waited for exactly these photos.
      if (wasBusy && !isBusy) syncer.lookAgain();
      wasBusy = isBusy;
    });
  }, console.warn);
// The edit page may be installed. It keeps its version until someone looks for
// a new one, and only the new one leads to the library.
void whenReady
  .then(() => navigator.serviceWorker?.getRegistration('./edit'))
  .then((registration) => registration?.update())
  .catch(console.warn);

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing in index.html');
followAddress();
startDiagnostics('library');
void library.start();
createRoot(root).render(
  <StrictMode>
    <CrashGuard text="雲端的照片不受影響，可以重新打開畫面。" onBug={recordBug}>
      <LoginGate>
        <Library />
      </LoginGate>
    </CrashGuard>
  </StrictMode>,
);
