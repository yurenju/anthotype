import { decodeRaw, type Raw, type RawInfo } from './decoder.ts';
import { type Backend, type GpuInfo, Screen } from './engine.ts';
import { type AppError, type ErrorInfo, toAppError } from './errors.ts';
import { UpdateMeter, type UpdateRate } from './meter.ts';
import { defaultParams, type Params } from './params.ts';

/** Longest side of the picture. Keeps the original off a phone's GPU. */
const PREVIEW_LONG_EDGE = 2560;
/** A second loss this soon means that rebuilding on this backend is no use. */
const RELAPSE_MS = 10_000;
const KEPT_ERRORS = 10;

export interface Timings {
  decodeMs: number;
  /** Everything between the decoder and the first picture. */
  prepareMs: number;
}

export interface State {
  /** Starting, loading or rebuilding. Other actions wait for it. */
  busy: boolean;
  gpu: GpuInfo | null;
  photo: (RawInfo & { asShotTemperature: number; asShotTint: number }) | null;
  params: Params;
  timings: Timings | null;
  updateRate: UpdateRate | null;
  deviceLosses: number;
  /** The problem to show. Cleared by the next successful action. */
  error: ErrorInfo | null;
  /** The last errors, also the ones that were handled. */
  recentErrors: (ErrorInfo & { at: string })[];
}

/** Everything the page does, without its controls. */
export class Editor {
  #state: State = {
    busy: false,
    gpu: null,
    photo: null,
    params: defaultParams(),
    timings: null,
    updateRate: null,
    deviceLosses: 0,
    error: null,
    recentErrors: [],
  };
  #screen: Screen | null = null;
  /** Kept to load again after a lost device. */
  #source: Raw | 'chart' | null = null;
  #meter = new UpdateMeter();
  #queue: Promise<unknown> = Promise.resolve();
  #frame: number | null = null;
  #lastLoss = Number.NEGATIVE_INFINITY;
  /** How many times the photo was drawn to the screen. */
  draws = 0;
  readonly #host: HTMLElement;
  readonly #onChange: (state: State) => void;

  /** Canvases go into `host`. `onChange` runs after every change of state. */
  constructor(host: HTMLElement, onChange: (state: State) => void) {
    this.#host = host;
    this.#onChange = onChange;
    // WebGPU reports a loss only when asked.
    setInterval(() => this.#checkDevice(), 500);
  }

  get state(): State {
    return structuredClone(this.#state);
  }

  /** `backend` is never replaced by the other one. Without it, both are tried. */
  start(backend: Backend | null): Promise<void> {
    return this.#run('startup', async () => {
      if (backend) {
        await this.#open(backend);
        return;
      }
      try {
        await this.#open('webgpu');
      } catch (thrown) {
        this.#remember(toAppError(thrown, 'startup'));
        await this.#open('webgl2');
      }
    });
  }

  loadFile(file: Blob): Promise<void> {
    return this.#run('load', async () => {
      const start = performance.now();
      const raw = await decodeRaw(file);
      const decoded = performance.now();
      this.#source = raw;
      this.#state.params = defaultParams();
      await this.#loadSource();
      this.#state.timings = {
        decodeMs: Math.round(decoded - start),
        prepareMs: Math.round(performance.now() - decoded),
      };
      this.#state.updateRate = null;
      this.#meter = new UpdateMeter();
    });
  }

  /** The built-in chart, to check the engine without a file. */
  loadChart(): Promise<void> {
    return this.#run('load', async () => {
      this.#source = 'chart';
      await this.#loadSource();
    });
  }

  /** Takes effect with the next frame. */
  setParams(params: Params): void {
    this.#state.params = structuredClone(params);
    this.#requestDraw();
    this.#onChange(this.#state);
  }

  switchBackend(backend: Backend): Promise<void> {
    return this.#run('switch-backend', async () => {
      const previous = this.#state.gpu?.backend;
      try {
        await this.#open(backend);
      } catch (thrown) {
        if (previous) await this.#open(previous);
        throw thrown;
      }
    });
  }

  simulateDeviceLoss(): void {
    this.#screen?.loseDevice();
    this.#checkDevice();
  }

  async readPixels(): Promise<{ width: number; height: number; rgba8: Uint8Array }> {
    let result = { width: 0, height: 0, rgba8: new Uint8Array() as Uint8Array };
    let error: unknown;
    await this.#run('readback', async () => {
      try {
        const engine = this.#requireScreen().engine;
        engine.setParams(JSON.stringify(this.#state.params));
        const pixels = await engine.readPixels();
        result = { width: pixels.width, height: pixels.height, rgba8: pixels.rgba8 };
        pixels.free();
      } catch (thrown) {
        error = thrown;
        throw thrown;
      }
    });
    if (error) throw toAppError(error, 'readback');
    return result;
  }

  /** Runs one action after the other, and records how it ended. */
  #run(stage: string, action: () => Promise<void>): Promise<void> {
    const result = this.#queue.then(async () => {
      this.#state.busy = true;
      this.#onChange(this.#state);
      try {
        await action();
        this.#state.error = null;
      } catch (thrown) {
        this.#fail(toAppError(thrown, stage));
      } finally {
        this.#state.busy = false;
        this.#onChange(this.#state);
        this.#requestDraw();
      }
    });
    this.#queue = result;
    return result;
  }

  /** Replaces the engine and brings the photo back. */
  async #open(backend: Backend): Promise<void> {
    this.#screen?.close();
    this.#screen = null;
    this.#state.gpu = null;
    const screen = await Screen.open(backend);
    screen.canvas.addEventListener('webglcontextlost', () => {
      if (this.#screen === screen) this.#recover('the browser took the WebGL context away');
    });
    this.#screen = screen;
    this.#state.gpu = screen.gpu;
    this.#host.append(screen.canvas);
    if (this.#source) await this.#loadSource();
  }

  async #loadSource(): Promise<void> {
    const { engine } = this.#requireScreen();
    const source = this.#source;
    this.#state.photo = null;
    if (source === 'chart') {
      engine.loadChart();
    } else if (source) {
      try {
        await engine.loadRaw(source.infoJson, source.samples, PREVIEW_LONG_EDGE);
      } catch (thrown) {
        const error = toAppError(thrown, 'prepare');
        // Another device can still show the photo, so only then keep it.
        if (error.code !== 'GPU_DEVICE_LOST') this.#source = null;
        throw error;
      }
      const [asShotTemperature = 0, asShotTint = 0] = engine.asShotLight() ?? [];
      this.#state.photo = { ...source.info, asShotTemperature, asShotTint };
    }
    this.#draw();
  }

  #requireScreen(): Screen {
    if (this.#screen) return this.#screen;
    throw toAppError(
      JSON.stringify({ code: 'GPU_UNAVAILABLE', stage: 'gpu-setup', message: 'no engine' }),
      'gpu-setup',
    );
  }

  #requestDraw(): void {
    this.#frame ??= requestAnimationFrame((now) => {
      this.#frame = null;
      // The action that is running asks for a new frame when it ends.
      if (this.#state.busy || !this.#screen || !this.#source) return;
      try {
        this.#draw();
        this.#meter.record(now);
        this.#state.updateRate = this.#meter.rate;
      } catch (thrown) {
        const error = toAppError(thrown, 'render');
        if (error.code === 'GPU_DEVICE_LOST') this.#recover(error.message);
        else this.#fail(error);
      }
      this.#onChange(this.#state);
    });
  }

  #draw(): void {
    const { engine } = this.#requireScreen();
    engine.setParams(JSON.stringify(this.#state.params));
    engine.present();
    this.draws++;
  }

  #checkDevice(): void {
    if (this.#state.busy || !this.#screen || this.#screen.gpu.backend !== 'webgpu') return;
    try {
      this.#screen.engine.check();
    } catch (thrown) {
      const error = toAppError(thrown, 'gpu');
      if (error.code === 'GPU_DEVICE_LOST') this.#recover(error.message);
      else this.#fail(error);
      this.#onChange(this.#state);
    }
  }

  /** Builds a new engine, on WebGL2 when the old backend does not hold. */
  #recover(message: string): void {
    const lost = this.#screen;
    if (!lost) return;
    this.#screen = null;
    const { backend } = lost.gpu;
    const relapsed = performance.now() - this.#lastLoss < RELAPSE_MS;
    this.#lastLoss = performance.now();
    this.#state.deviceLosses++;
    this.#remember(
      toAppError(JSON.stringify({ code: 'GPU_DEVICE_LOST', stage: backend, message }), backend),
    );
    this.#run('recover', async () => {
      lost.close();
      try {
        await this.#open(relapsed ? 'webgl2' : backend);
      } catch (thrown) {
        this.#remember(toAppError(thrown, 'recover'));
        await this.#open('webgl2');
      }
    });
  }

  #fail(error: AppError): void {
    this.#state.error = error.toJSON();
    this.#remember(error);
  }

  #remember(error: AppError): void {
    console.warn(error.code, error.stage, error.message);
    const entry = { ...error.toJSON(), at: new Date().toISOString() };
    this.#state.recentErrors = [entry, ...this.#state.recentErrors].slice(0, KEPT_ERRORS);
  }
}
