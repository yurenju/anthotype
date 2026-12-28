import './global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { closeOverlay } from './actions.ts';
import { device, editor, offline, showToast, soak } from './app.ts';
import { finishWheel } from './crop-editing.ts';
import { tryDecodeRaw } from './decoder.ts';
import { browser } from './device/surroundings.ts';
import { createDiagnostics } from './diagnostics.ts';
import { type Backend, curveOutputs, Screen } from './engine.ts';
import { browser as offlineBrowser } from './offline/surroundings.ts';
import { completeParams } from './params.ts';
import { App } from './ui/App.tsx';
import { CrashGuard } from './ui/CrashGuard.tsx';

editor.connect({
  openScreen: (backend) => Screen.open(backend),
  tryDecodeRaw: (file) => tryDecodeRaw(file),
  curveOutputs,
});

offline.connect(offlineBrowser);
// Not later, because then there may be something to lose. Nothing else starts
// in a page that is about to be loaded again.
if (await offline.switchToNewVersion()) await new Promise(() => {});

/** For browser tests and `pnpm debug:browser`. */
const api = {
  loadFile: (file: Blob) => device.choose(new File([file], 'photo')),
  loadChart: () => editor.loadChart(),
  /** Counts as a step, like letting go of a slider. Missing fields are at their default. */
  setParams: (params: Parameters<typeof completeParams>[0]) => {
    editor.setParams(completeParams(params));
    editor.commit('設定參數');
  },
  switchBackend: (backend: Backend) => editor.switchBackend(backend),
  getState: () => editor.state,
  /** Whether a reload would bring back the open photo with its last step. */
  isStored: () => device.isStored,
  /** Whether nothing is being opened, closed or built, whatever the result. */
  isIdle: () => !editor.state.busy && !device.state.busy,
  getDraws: () => editor.draws,
  readPixels: () => editor.readPixels(),
  simulateDeviceLoss: () => editor.simulateDeviceLoss(),
  runSoak: (durationMs?: number) => soak.start(durationMs),
  isOfflineReady: () => offline.state.files === 'ready',
  getDiagnostics: () => createDiagnostics(editor.state, soak.store.get().result),
};
declare global {
  interface Window {
    __anthotype: typeof api;
  }
}
window.__anthotype = api;

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing in edit.html');
createRoot(root).render(
  <StrictMode>
    {/* The photo and the edits are not part of the components. */}
    <CrashGuard
      text="照片和調整還在，可以重新打開畫面。"
      onBug={(error) => editor.recordBug(error)}
    >
      <App />
    </CrashGuard>
  </StrictMode>,
);
addEventListener('error', (event) => editor.recordBug(event.error ?? event.message));
addEventListener('unhandledrejection', (event) => editor.recordBug(event.reason));

const options = new URLSearchParams(location.search);
editor.limitPreview(Number(options.get('preview')));
const requested = options.get('backend');
const started = editor.start(requested === 'webgpu' || requested === 'webgl2' ? requested : null);
void device.start({
  ...browser,
  page: {
    finishEdits: finishWheel,
    closeOverlay,
    say: (text) => showToast(text, 2600),
    recordBug: (thrown) => editor.recordBug(thrown),
  },
});
await started;
// It would compete with the engine for the network.
await offline.prepare();
