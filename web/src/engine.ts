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

/** An engine with the canvas it draws to. */
export class Screen {
  readonly canvas: HTMLCanvasElement;
  readonly engine: WebEngine;
  readonly gpu: GpuInfo;

  private constructor(canvas: HTMLCanvasElement, engine: WebEngine, gpu: GpuInfo) {
    this.canvas = canvas;
    this.engine = engine;
    this.gpu = gpu;
  }

  /** A canvas keeps its first kind of context, so every engine gets a new one. */
  static async open(backend: Backend): Promise<Screen> {
    loaded ??= init({ module_or_path: wasmUrl }).catch((error) => {
      // Lets the next attempt download it again.
      loaded = undefined;
      throw error;
    });
    await loaded;
    const canvas = document.createElement('canvas');
    const engine = await WebEngine.create(canvas, backend);
    const gpu: GpuInfo = JSON.parse(engine.info());
    if (backend === 'webgpu') gpu.name = await webgpuName();
    return new Screen(canvas, engine, gpu);
  }

  /** Loses the device on purpose. Also the fastest way to free its memory. */
  loseDevice(): void {
    if (this.gpu.backend === 'webgl2') {
      this.canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    } else {
      this.engine.destroy();
    }
  }

  close(): void {
    this.canvas.remove();
    try {
      this.loseDevice();
      this.engine.free();
    } catch (error) {
      // A lost device may refuse to be cleaned up. Nothing depends on it.
      console.warn('closing the engine failed', error);
    }
  }
}

/** wgpu leaves the name empty in browsers. */
async function webgpuName(): Promise<string> {
  const { info } = (await navigator.gpu.requestAdapter()) ?? {};
  if (!info) return '';
  return [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ');
}
