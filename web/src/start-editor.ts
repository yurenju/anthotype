// What the edit page and the library both do before someone can edit a photo.
import { closeOverlay } from './actions.ts';
import { device, editor, showToast, soak } from './app.ts';
import { finishWheel } from './crop-editing.ts';
import { tryDecodePhoto } from './decoder.ts';
import type { DeviceSurroundings } from './device/photos.ts';
import { browser } from './device/surroundings.ts';
import { createDiagnostics } from './diagnostics.ts';
import { collectRecent, recordBug } from './diagnostics/diagnostics.ts';
import { type Backend, curveOutputs, Screen } from './engine.ts';
import { me } from './me.ts';
import { offline } from './offline/this-page.ts';
import { completeParams } from './params.ts';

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
  getDiagnostics: async () =>
    createDiagnostics(editor.state, soak.store.get().result, await collectRecent()),
};
declare global {
  interface Window {
    __anthotype: typeof api;
  }
}

/** Comes first, and only once. */
export function connectEditor(): void {
  editor.connect({
    openScreen: (backend) => Screen.open(backend),
    tryDecodePhoto: (file) => tryDecodePhoto(file),
    curveOutputs,
  });
  editor.author = me;
  window.__anthotype = api;
  addEventListener('error', (event) => editor.recordBug(event.error ?? event.message));
  addEventListener('unhandledrejection', (event) => editor.recordBug(event.reason));
}

/** With what the address asks for. */
export function startEngine(): Promise<void> {
  const options = new URLSearchParams(location.search);
  editor.limitPreview(Number(options.get('preview')));
  const requested = options.get('backend');
  return editor.start(requested === 'webgpu' || requested === 'webgl2' ? requested : null);
}

/** Where the page is not like the edit page. */
type Change = Pick<
  DeviceSurroundings,
  'address' | 'isLibrary' | 'makeRoom' | 'needsPlain' | 'showLook' | 'showPlain'
>;

export const startPhotos = (change: Partial<Change> = {}): Promise<void> =>
  device.start({
    ...browser,
    ...change,
    page: {
      finishEdits: finishWheel,
      closeOverlay,
      say: (text) => showToast(text, 2600),
      recordBug: (thrown) => {
        editor.recordBug(thrown);
        recordBug(thrown);
      },
    },
  });
