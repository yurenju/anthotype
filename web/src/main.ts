import { type Backend, createEngine, type GpuInfo, type WebEngine } from './engine.ts';
import { type ErrorInfo, toAppError } from './errors.ts';

export interface State {
  status: 'loading' | 'ready' | 'error';
  gpu: GpuInfo | null;
  error: ErrorInfo | null;
}

const state: State = { status: 'loading', gpu: null, error: null };
let engine: WebEngine | undefined;

const wanted = new URLSearchParams(location.search).get('backend') as Backend | null;
const canvas = document.createElement('canvas');
document.querySelector('#app')?.append(canvas);

const api = {
  getState: (): State => structuredClone(state),
  async readPixels() {
    const pixels = await engine?.readPixels();
    if (!pixels) throw new Error('the engine is not ready');
    return { width: pixels.width, height: pixels.height, rgba8: pixels.rgba8 };
  },
};
export type DebugApi = typeof api;

declare global {
  interface Window {
    __anthotype: DebugApi;
  }
}
window.__anthotype = api;

try {
  engine = await createEngine(canvas, wanted ?? 'webgpu');
  state.gpu = JSON.parse(engine.info());
  engine.loadChart();
  engine.present();
  state.status = 'ready';
} catch (thrown) {
  state.error = toAppError(thrown, 'startup').toJSON();
  state.status = 'error';
}
