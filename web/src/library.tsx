// The page behind the login. It must not load the engine or the decoder, which
// are several MB.
import './global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { imports } from './import/status.ts';
import { followAddress } from './library/address.ts';
import { library, type LocalPhoto } from './library/library.ts';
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
  setLocal: (photos: LocalPhoto[]) => library.setLocal(photos),
  refresh: library.refresh,
};
declare global {
  interface Window {
    __library: typeof api;
  }
}
window.__library = api;

// Files from the last visit may wait for their upload. That comes after the
// first photos, or at once when there are none.
const startImporter = async () => (await import('./import/importer.ts')).importer.start();
const whenEmpty = new Promise<void>((resolve) => {
  const stop = library.store.subscribe(() => {
    if (library.state.list?.length !== 0) return;
    stop();
    resolve();
  });
});
void Promise.race([library.afterFirstScreen, whenEmpty])
  .then(startImporter)
  .catch((thrown) => {
    console.warn(thrown);
    imports.set({ problem: 'PROGRAM_NOT_LOADED' });
  });

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing in index.html');
followAddress();
void library.start();
createRoot(root).render(
  <StrictMode>
    <CrashGuard text="雲端的照片不受影響，可以重新打開畫面。" onBug={console.error}>
      <LoginGate>
        <Library />
      </LoginGate>
    </CrashGuard>
  </StrictMode>,
);
