import init, { WebEngine } from './wasm/web-engine.js';
import wasmUrl from './wasm/web-engine_bg.wasm?url';

export type Backend = 'webgpu' | 'webgl2';

/** Same fields as `GpuInfo` in crates/engine/src/gpu.rs. */
export interface GpuInfo {
  backend: Backend;
  name: string;
  driver: string;
  maxTextureSize: number;
  maxBufferSize: number;
}

let loaded: Promise<unknown> | undefined;

/** A canvas keeps its first kind of context, so every engine needs a new one. */
export async function createEngine(canvas: HTMLCanvasElement, backend: Backend) {
  loaded ??= init({ module_or_path: wasmUrl });
  await loaded;
  return WebEngine.create(canvas, backend);
}

export type { WebEngine };
