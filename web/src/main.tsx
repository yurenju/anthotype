import './global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { editor, offline } from './app.ts';
import { recordBug, startDiagnostics } from './diagnostics/diagnostics.ts';
import { browser as offlineBrowser } from './offline/surroundings.ts';
import { browser as libraryBrowser } from './offline/to-library-surroundings.ts';
import { ToLibrary } from './offline/to-library.ts';
import { connectEditor, startEngine, startPhotos } from './start-editor.ts';
import { App } from './ui/App.tsx';
import { CrashGuard } from './ui/CrashGuard.tsx';

offline.connect(offlineBrowser);
// Not later, because then there may be something to lose. Nothing else starts
// in a page that is about to be loaded again.
if (await offline.switchToNewVersion()) await new Promise(() => {});

if (__HAS_LIBRARY__) {
  const toLibrary = new ToLibrary(libraryBrowser);
  if (await toLibrary.tryGo()) await new Promise(() => {});
  toLibrary.watch();
}

startDiagnostics('edit');
connectEditor();

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing in edit.html');
createRoot(root).render(
  <StrictMode>
    {/* The photo and the edits are not part of the components. */}
    <CrashGuard
      text="照片和調整還在，可以重新打開畫面。"
      onBug={(error) => {
        editor.recordBug(error);
        recordBug(error);
      }}
    >
      <App />
    </CrashGuard>
  </StrictMode>,
);

const started = startEngine();
void startPhotos();
await started;
// It would compete with the engine for the network.
await offline.prepare();
