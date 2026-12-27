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

const isDeviceLost = (thrown: unknown): boolean =>
  toAppError(thrown, 'gpu').code === 'GPU_DEVICE_LOST';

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
  /** Kept to load again on another device. */
  #source: Raw | 'chart' | null = null;
  /** Whether the engine holds the source. */
  #loaded = false;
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
    // The engine reports a loss only when asked.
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
      this.#state.params = defaultParams();
      this.#state.timings = null;
      this.#state.updateRate = null;
      this.#meter = new UpdateMeter();
      await this.#replaceSource(raw);
      this.#state.timings = {
        decodeMs: Math.round(decoded - start),
        prepareMs: Math.round(performance.now() - decoded),
      };
    });
  }

  /** The built-in chart, to check the engine without a file. */
  loadChart(): Promise<void> {
    return this.#run('load', () => this.#replaceSource('chart'));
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
        if (previous && !isDeviceLost(thrown)) await this.#open(previous);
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

  /**
   * Runs one action after the other, and records how it ended. When the device
   * is lost on the way, this builds a new one and brings the photo back.
   */
  #run(stage: string, action: () => Promise<void>): Promise<void> {
    const result = this.#queue.then(async () => {
      this.#state.busy = true;
      this.#onChange(this.#state);
      try {
        await action();
        this.#state.error = null;
      } catch (thrown) {
        await this.#handleFailure(toAppError(thrown, stage));
      } finally {
        this.#state.busy = false;
        // The device may have been lost while the action did not use it.
        this.#checkDevice();
        this.#onChange(this.#state);
        this.#requestDraw();
      }
    });
    this.#queue = result;
    return result;
  }

  async #handleFailure(error: AppError): Promise<void> {
    const screen = this.#screen;
    if (error.code !== 'GPU_DEVICE_LOST' || !screen) {
      this.#fail(error);
      return;
    }
    try {
      await this.#rebuild(screen, error);
      this.#state.error = null;
    } catch (thrown) {
      this.#fail(toAppError(thrown, 'recover'));
    }
  }

  #close(): void {
    this.#screen?.close();
    this.#screen = null;
    this.#loaded = false;
    this.#state.gpu = null;
  }

  /** Replaces the engine and brings the photo back. */
  async #open(backend: Backend): Promise<void> {
    this.#close();
    const screen = await Screen.open(backend);
    this.#screen = screen;
    this.#state.gpu = screen.gpu;
    this.#host.append(screen.canvas);
    if (this.#source) await this.#loadSource();
  }

  async #replaceSource(source: Raw | 'chart'): Promise<void> {
    this.#source = source;
    try {
      await this.#loadSource();
    } catch (thrown) {
      // After a lost device the photo is loaded again.
      if (!isDeviceLost(thrown)) this.#source = null;
      throw thrown;
    }
  }

  async #loadSource(): Promise<void> {
    const { engine } = this.#requireScreen();
    const source = this.#source;
    this.#loaded = false;
    this.#state.photo = null;
    if (source === 'chart') {
      engine.loadChart();
    } else if (source) {
      await engine.loadRaw(source.infoJson, source.samples, PREVIEW_LONG_EDGE);
      const [asShotTemperature = 0, asShotTint = 0] = engine.asShotLight() ?? [];
      this.#state.photo = { ...source.info, asShotTemperature, asShotTint };
    }
    this.#loaded = true;
    try {
      this.#draw();
    } catch (thrown) {
      // The photo is fine. The next frame reports the parameters again.
      if (toAppError(thrown, 'render').code !== 'PARAMS_INVALID') throw thrown;
    }
  }

  #requireScreen(): Screen {
    if (this.#screen) return this.#screen;
    throw toAppError(
      JSON.stringify({ code: 'GPU_UNAVAILABLE', stage: 'gpu-setup', message: 'no engine' }),
      'gpu-setup',
    );
  }

  #requestDraw(): void {
    if (this.#frame !== null) return;
    this.#frame = requestAnimationFrame((now) => {
      this.#frame = null;
      // The action that is running asks for a new frame when it ends.
      if (this.#state.busy || !this.#loaded) return;
      try {
        this.#draw();
        this.#meter.record(now);
        this.#state.updateRate = this.#meter.rate;
        if (this.#state.error?.code === 'PARAMS_INVALID') this.#state.error = null;
      } catch (thrown) {
        this.#recoverOrFail(toAppError(thrown, 'render'));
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
    if (this.#state.busy || !this.#screen) return;
    try {
      this.#screen.engine.check();
    } catch (thrown) {
      this.#recoverOrFail(toAppError(thrown, 'gpu'));
      this.#onChange(this.#state);
    }
  }

  /** For errors outside of an action. */
  #recoverOrFail(error: AppError): void {
    const screen = this.#screen;
    if (error.code === 'GPU_DEVICE_LOST' && screen) {
      void this.#run('recover', () => this.#rebuild(screen, error));
    } else {
      this.#fail(error);
    }
  }

  /** Builds a new engine, on WebGL2 when the old backend does not hold. */
  async #rebuild(lost: Screen, error: AppError): Promise<void> {
    // Two checks can notice the same loss.
    if (this.#screen !== lost) return;
    const relapsed = performance.now() - this.#lastLoss < RELAPSE_MS;
    this.#lastLoss = performance.now();
    this.#state.deviceLosses++;
    this.#remember(error);
    try {
      try {
        await this.#open(relapsed ? 'webgl2' : lost.gpu.backend);
      } catch (thrown) {
        this.#remember(toAppError(thrown, 'recover'));
        await this.#open('webgl2');
      }
    } catch (thrown) {
      // Without an engine, nothing tries again until the user does.
      this.#close();
      throw thrown;
    }
  }

  #fail(error: AppError): void {
    const shown = this.#state.error;
    this.#state.error = error.toJSON();
    // Dragging a slider repeats the same error on every frame.
    if (shown?.code !== error.code || shown.message !== error.message) this.#remember(error);
  }

  #remember(error: AppError): void {
    console.warn(error.code, error.stage, error.message);
    const entry = { ...error.toJSON(), at: new Date().toISOString() };
    this.#state.recentErrors = [entry, ...this.#state.recentErrors].slice(0, KEPT_ERRORS);
  }
}
