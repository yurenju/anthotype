import type { CurvePoint } from './params.ts';
import init, { evaluateCurve, type WebDevice, WebEngine } from './wasm/web-engine.js';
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
  /** The engine cannot be called while it loads or reads back. This can. */
  readonly #device: WebDevice;
  #closed = false;

  private constructor(canvas: HTMLCanvasElement, engine: WebEngine, gpu: GpuInfo) {
    this.canvas = canvas;
    this.engine = engine;
    this.gpu = gpu;
    this.#device = engine.device();
    // wgpu does not notice this and would wait for the GPU forever.
    canvas.addEventListener('webglcontextlost', () => {
      if (!this.#closed) this.#device.markLost('the browser took the WebGL context away');
    });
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
      this.#device.destroy();
    }
  }

  close(): void {
    this.#closed = true;
    this.canvas.remove();
    try {
      this.loseDevice();
      this.#device.free();
      this.engine.free();
    } catch (error) {
      // A lost device may refuse to be cleaned up. Nothing depends on it.
      console.warn('closing the engine failed', error);
    }
  }
}

/** Outputs of a curve. Needs an engine to have been opened, unless the curve is straight. */
export function curveOutputs(points: readonly CurvePoint[], inputs: number[]): number[] {
  const isStraight =
    points[0]?.[0] === 0 && points.at(-1)?.[0] === 1 && points.every(([x, y]) => x === y);
  if (isStraight) return inputs;
  return [...evaluateCurve(new Float64Array(points.flat()), new Float64Array(inputs))];
}

/** wgpu leaves the name empty in browsers. Asks for the adapter that gpu.rs gets. */
async function webgpuName(): Promise<string> {
  const { info } =
    (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })) ?? {};
  if (!info) return '';
  return [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ');
}
