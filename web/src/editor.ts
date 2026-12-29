import { AppError, type ErrorInfo, toAppError } from '../../shared/errors.ts';
import { failed, ok, type Result } from '../../shared/result.ts';
import type { Author } from './author.ts';
import { Closeup } from './closeup.ts';
import type { Decoded, ImageInfo, RawInfo } from './decoder.ts';
import type { Backend, GpuInfo, Screen } from './engine.ts';
import { addStep, currentParams, goTo, type History, newHistory } from './history.ts';
import { UpdateMeter, type UpdateRate } from './meter.ts';
import {
  type Channel,
  type CurvePoint,
  defaultParams,
  initialParams,
  MIX_COLORS,
  type MixColor,
  type Params,
  type PhotoKind,
  sameParams,
} from './params.ts';
import { Store } from './store.ts';
import { sameSection, type Section, type Size } from './view.ts';

/** Longest side of the picture. Keeps the original off a phone's GPU. */
const PREVIEW_LONG_EDGE = 2560;
/** A second loss this soon means that rebuilding on this backend is no use. */
const RELAPSE_MS = 10_000;
const KEPT_ERRORS = 10;

export type Photo = (RawInfo & { asShotTemperature: number; asShotTint: number }) | ImageInfo;

export interface Timings {
  decodeMs: number;
  /** Everything between the decoder and the first picture. */
  prepareMs: number;
}

/** Counts of pixels, 64 bins from dark to bright. */
export interface Histogram {
  display: [red: Bins, green: Bins, blue: Bins];
  /** What goes into each curve. */
  curveInput: Record<Channel, Bins>;
}
export type Bins = Uint32Array;
const BINS = 64;

export interface State {
  /** Starting, loading or rebuilding. Other actions wait for it. */
  busy: boolean;
  gpu: GpuInfo | null;
  photo: Photo | null;
  /** Of the picture on the canvas, also of the chart. */
  size: Size | null;
  /** Of the finished picture with all pixels of the photo. The chart has none. */
  fullSize: Size | null;
  /** The part of it that is on the canvas, or null for all of it. */
  section: Section | null;
  /** Goes up with every opened file. */
  opened: number;
  /** The last one is another file of the photo from before. The page looks at the same place. */
  keepsPlace: boolean;
  /** What is drawn. During a drag, this is ahead of the last step. */
  params: Params;
  history: History;
  /** Whether the unedited photo is shown for a moment instead of `params`. */
  comparing: boolean;
  /** Whether the canvas has the whole photo, to choose a crop on it. */
  cropping: boolean;
  /** Whether the page changes masks. Never together with `cropping`. */
  masking: boolean;
  /** Only kept up to date while someone calls `watchHistogram`. */
  histogram: Histogram | null;
  timings: Timings | null;
  updateRate: UpdateRate | null;
  deviceLosses: number;
  /** The problem to show. Cleared by the next successful action. */
  error: ErrorInfo | null;
  /** The last errors, also the ones that were handled. */
  recentErrors: (ErrorInfo & { at: string })[];
}

type Engine = Screen['engine'];
/** What the editor uses of a `Screen`. */
export type EngineScreen = Pick<Screen, 'canvas' | 'gpu' | 'loseDevice' | 'close'> & {
  engine: Pick<
    Engine,
    | 'asShotLight'
    | 'check'
    | 'computeCloseup'
    | 'endExport'
    | 'exportNext'
    | 'exportProgress'
    | 'freeCloseup'
    | 'fullSize'
    | 'loadChart'
    | 'loadPhoto'
    | 'nextCloseup'
    | 'outputSize'
    | 'present'
    | 'presentView'
    | 'readPixels'
    | 'setParams'
    | 'startCloseup'
    | 'startExport'
    | 'showMask'
    | 'startHistogram'
    | 'startColorPick'
    | 'startPick'
    | 'takeHistogram'
    | 'takeColorPick'
    | 'takePick'
  >;
};

/** The parts that need WebAssembly. Unit tests replace them. */
export interface EditorSurroundings {
  openScreen(backend: Backend): Promise<EngineScreen>;
  tryDecodePhoto(file: Blob): Promise<Result<Decoded>>;
  /** Outputs of a curve, like the engine draws it. */
  curveOutputs(points: readonly CurvePoint[], inputs: number[]): number[];
}

interface ExportOptions {
  /** Never makes the picture larger. Null is all pixels. */
  longEdge: number | null;
  /** Whether the file says where the photo was taken, if the original does. */
  withPlace: boolean;
  /** From 0 to 1. */
  onProgress: (done: number) => void;
  /** Asked after every piece. */
  isCancelled: () => boolean;
}

/** What a photo starts with. */
export interface Beginning {
  /** Of the file. */
  name: string;
  history: History;
  /** See `State.keepsPlace`. */
  keepsPlace?: boolean;
}
/** Without anything from before. */
export const asNew = (file: Blob, kind: PhotoKind): Beginning => ({
  name: file instanceof File ? file.name : '',
  history: newHistory(initialParams(kind)),
});

/** Without a photo, everything is as for a RAW. */
/** While the photo is still being read, the edits may show it. */
export const kindOf = ({ photo, params }: Pick<State, 'photo' | 'params'>): PhotoKind =>
  photo?.kind ?? (params.whiteBalance.mode === 'relative' ? 'image' : 'raw');

const sameSize = (a: Size | null, b: Size | null): boolean =>
  a?.width === b?.width && a?.height === b?.height;

const isDeviceLost = (thrown: unknown): boolean =>
  toAppError(thrown, 'gpu').code === 'GPU_DEVICE_LOST';

/** Everything the page does, without its controls. */
export class Editor {
  /** Holds a new object after every change. */
  readonly store = new Store<State>({
    busy: false,
    gpu: null,
    photo: null,
    size: null,
    fullSize: null,
    section: null,
    opened: 0,
    keepsPlace: false,
    params: defaultParams(),
    history: newHistory(defaultParams()),
    comparing: false,
    cropping: false,
    masking: false,
    histogram: null,
    timings: null,
    updateRate: null,
    deviceLosses: 0,
    error: null,
    recentErrors: [],
  });
  /** Who makes the steps. */
  author: Author = { device: '', kind: 'computer' };
  #around: EditorSurroundings | null = null;
  #screen: EngineScreen | null = null;
  /** Kept to load again on another device. */
  #source: Decoded | 'chart' | null = null;
  /** Of the opened file. Not in the state, which bug reports are made from. */
  #fileName = '';
  /** Whether the engine holds the source. */
  #loaded = false;
  /** The parameters that the canvas shows, or null when it has to be drawn. */
  #drawn: string | null = null;
  /** The part of the picture that the page wants on the canvas. */
  #section: Section | null = null;
  /** The mask that the page wants to see on the canvas. */
  #shownMask: string | null = null;
  #previewLongEdge = PREVIEW_LONG_EDGE;
  readonly #closeup = new Closeup(
    () => this.#requestDraw(),
    (error) => {
      if (error.code === 'GPU_DEVICE_LOST') this.#recoverOrFail(error);
      else this.#keepPreview(error);
    },
  );
  #meter = new UpdateMeter();
  #queue: Promise<unknown> = Promise.resolve();
  #frame: number | null = null;
  #lastLoss = Number.NEGATIVE_INFINITY;
  #histogram = { watchers: 0, outdated: true, running: false, scheduled: false };
  /** How many times tones were asked for. Only the last one gets an answer. */
  #picks = 0;
  /** How many times the photo was drawn to the screen. */
  draws = 0;
  #host: HTMLElement | null = null;

  constructor() {
    // The engine reports a loss only when asked.
    setInterval(() => this.#checkDevice(), 500);
  }

  /** Comes before everything else. */
  connect(around: EditorSurroundings): void {
    this.#around = around;
  }
  get around(): EditorSurroundings {
    if (!this.#around) throw new Error('the editor is not connected');
    return this.#around;
  }

  get state(): State {
    return this.store.get();
  }

  /** For browser tests, whose small photos would have no more pixels than the preview. */
  limitPreview(longEdge: number): void {
    if (longEdge > 0) this.#previewLongEdge = Math.min(longEdge, PREVIEW_LONG_EDGE);
  }

  /** Puts the canvas into `host`, now and whenever it is replaced. */
  attach(host: HTMLElement): void {
    this.#host = host;
    if (this.#screen) host.append(this.#screen.canvas);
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

  /**
   * `begin` is asked for the steps once the file is decoded, while the last
   * photo is still there. With null, that one stays.
   */
  loadFile(
    file: Blob,
    begin: (kind: PhotoKind) => Promise<Beginning | null> = async (kind) => asNew(file, kind),
  ): Promise<void> {
    return this.#run('load', async () => {
      const start = performance.now();
      const photo = await this.around.tryDecodePhoto(file);
      if (!photo.ok) throw photo.error;
      const decoded = performance.now();
      const beginning = await begin(photo.value.info.kind);
      if (!beginning) return;
      const { name, history, keepsPlace = false } = beginning;
      this.#fileName = name;
      this.store.set({
        params: currentParams(history),
        history,
        comparing: false,
        ...{ opened: this.state.opened + 1, keepsPlace },
        // They were about the last photo.
        ...{ cropping: false, masking: false },
        timings: null,
        updateRate: null,
      });
      this.#meter = new UpdateMeter();
      this.#closeup.allow();
      const begun = performance.now();
      await this.#replaceSource(photo.value);
      const timings = {
        decodeMs: Math.round(decoded - start),
        prepareMs: Math.round(performance.now() - begun),
      };
      this.store.set({ timings });
    });
  }

  /** Lets go of the photo and its steps. The engine stays. */
  closePhoto(): Promise<void> {
    return this.#run('close', async () => {
      this.#source = null;
      this.#fileName = '';
      this.#unload();
      const params = defaultParams();
      this.store.set({
        params,
        history: newHistory(params),
        keepsPlace: false,
        comparing: false,
        cropping: false,
        masking: false,
        timings: null,
        updateRate: null,
      });
    });
  }

  /**
   * Hands over a canvas with the whole picture of the last step, whatever the
   * page shows of it. `read` has to do so at once: nobody sees it, because the
   * right part is back before the browser draws. Null when there is none.
   */
  withPicture<T>(read: (canvas: HTMLCanvasElement) => T): T | null {
    const screen = this.#screen;
    if (!screen || !this.#loaded || !this.state.photo) return null;
    try {
      screen.engine.setParams(JSON.stringify(currentParams(this.state.history)));
      screen.engine.showMask(undefined);
      screen.engine.present(false);
      const result = read(screen.canvas);
      this.#drawn = null;
      this.#draw();
      return result;
    } catch (thrown) {
      // Whatever is wrong, the next frame finds it again and says so.
      console.warn(thrown);
      this.#drawn = null;
      this.#requestDraw();
      return null;
    }
  }

  /** The built-in chart, to check the engine without a file. */
  loadChart(): Promise<void> {
    return this.#run('load', () => this.#replaceSource('chart'));
  }

  /**
   * Takes effect with the next frame. The picture does not wait for React,
   * which hears about it at the same time.
   */
  setParams(params: Params): void {
    this.#requestDraw();
    this.store.set({ params });
  }

  /** Makes a step of what changed since the last one. Without a change, there is none. */
  commit(name: string): void {
    const made = { by: this.author, at: Date.now() };
    const history = addStep(this.state.history, name, this.state.params, made);
    if (history !== this.state.history) this.store.set({ history });
  }

  /** Whether a drag has not ended yet. */
  get isChanging(): boolean {
    const { params, history } = this.state;
    return !sameParams(params, currentParams(history));
  }

  /** Other steps for the same photo. Not during a drag, which would jump. */
  replaceHistory(history: History): void {
    const params = currentParams(history);
    const isSame = sameParams(params, this.state.params);
    this.store.set({ history });
    if (!isSame) this.setParams(params);
  }

  /** Returns false when there is no such step, or a drag has not ended yet. */
  goToStep(index: number): boolean {
    const { history } = this.state;
    if (this.isChanging) return false;
    const next = goTo(history, index);
    if (next === history) return false;
    this.store.set({ history: next });
    this.setParams(currentParams(next));
    return true;
  }

  /** Shows the unedited photo in its crop. Changes neither the parameters nor the steps. */
  compare(comparing: boolean): void {
    if (comparing === this.state.comparing) return;
    this.store.set({ comparing });
    this.#requestDraw();
  }

  /**
   * Shows the whole photo with its quarter turns, instead of what the crop
   * leaves of it. Angle and frame are for the page to show.
   */
  setCropping(cropping: boolean): void {
    if (cropping === this.state.cropping) return;
    this.store.set({ cropping, masking: this.state.masking && !cropping });
    this.#requestDraw();
  }

  /** Shows the picture as usual. What is on top of it is for the page to show. */
  setMasking(masking: boolean): void {
    if (masking === this.state.masking) return;
    if (masking) this.setCropping(false);
    this.store.set({ masking });
  }

  /** Paints where a mask applies over the canvas, and nowhere else. */
  showMask(id: string | null): void {
    if (id === this.#shownMask) return;
    this.#shownMask = id;
    this.#requestDraw();
  }

  /**
   * Draws only this part of the picture, with as many pixels as the screen has.
   * Null is all of it. `State.section` says when it is on the canvas.
   */
  setSection(section: Section | null): void {
    // While the photo is prepared again, the page has nothing to zoom either.
    if (!section && !this.state.busy) this.#closeup.allow();
    if (sameSection(section, this.#section)) return;
    this.#section = section;
    this.#requestDraw();
  }

  /** Builds the engine again after an error, and keeps the photo and edits. */
  retry(): Promise<void> {
    return this.start(null);
  }

  /** Puts a bug of the page into the diagnostics. */
  recordBug(thrown: unknown): void {
    this.#remember(toAppError(thrown, 'page'));
  }

  dismissError(): void {
    this.store.set({ error: null });
  }

  /** Keeps `State.histogram` up to date until the returned function is called. */
  watchHistogram(): () => void {
    this.#histogram.watchers++;
    this.#scheduleHistogram();
    return () => {
      this.#histogram.watchers--;
    };
  }

  /**
   * The input of each curve at a place on the picture, from 0 to 1. Null when
   * something else, such as a new photo, came first.
   */
  async pickTones(x: number, y: number): Promise<Record<Channel, number> | null> {
    const tones = await this.#pick(
      (engine) => engine.startPick(x, y),
      (engine) => engine.takePick(),
    );
    if (!tones) return null;
    const [all = 0, red = 0, green = 0, blue = 0] = tones;
    return { all, red, green, blue };
  }

  /**
   * How much of the edit of each color the surroundings of a place get. The sum
   * is 1, or less when a part is gray. `width` is the side of the square to look
   * at. All are shares of the picture. Null like `pickTones`.
   */
  async pickColors(x: number, y: number, width: number): Promise<Record<MixColor, number> | null> {
    const shares = await this.#pick(
      (engine) => engine.startColorPick(x, y, width),
      (engine) => engine.takeColorPick(),
    );
    if (!shares) return null;
    const entries = MIX_COLORS.map((color, i) => [color, shares[i] ?? 0]);
    return Object.fromEntries(entries) as Record<MixColor, number>;
  }

  /** Waits for what the GPU finds at a place. */
  async #pick<T>(
    start: (engine: EngineScreen['engine']) => void,
    take: (engine: EngineScreen['engine']) => T | undefined,
  ): Promise<T | null> {
    const screen = this.#screen;
    const isUsable = () => !this.state.busy && this.#loaded && this.#screen === screen;
    if (!screen || !isUsable()) return null;
    const pick = ++this.#picks;
    try {
      start(screen.engine);
      while (isUsable() && pick === this.#picks) {
        const found = take(screen.engine);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
    } catch (thrown) {
      this.#recoverOrFail(toAppError(thrown, 'pick'));
    }
    return null;
  }

  switchBackend(backend: Backend): Promise<void> {
    return this.#run('switch-backend', async () => {
      const previous = this.state.gpu?.backend;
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
        engine.setParams(JSON.stringify(this.state.params));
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

  get fileName(): string {
    return this.#fileName;
  }

  /** Whether the original says where it was taken. */
  get hasPlace(): boolean {
    const source = this.#source;
    return source !== null && source !== 'chart' && source.shot.place !== null;
  }

  /** Size of the finished picture. Only while there is a photo and nothing else is going on. */
  exportSize(longEdge: number | null): { width: number; height: number } {
    const { engine } = this.#requireScreen();
    engine.setParams(JSON.stringify(this.state.params));
    const [width = 0, height = 0] = engine.fullSize(longEdge);
    return { width, height };
  }

  /**
   * The edited photo as a JPEG, or null when it was cancelled. A failure is for
   * the caller to show. The photo and its edits stay, also after a lost device.
   */
  async tryExport(options: ExportOptions): Promise<Result<Blob | null>> {
    let result: Result<Blob | null> = ok(null);
    await this.#run('export', async () => {
      try {
        result = ok(await this.#export(options));
      } catch (thrown) {
        const error = toAppError(thrown, 'export');
        result = failed(error);
        // Brings the photo back, or lets the page say that there is no engine.
        if (isDeviceLost(error) || !this.#screen) throw error;
        this.#remember(error);
      }
    });
    return result;
  }

  async #export(options: ExportOptions): Promise<Blob | null> {
    const { longEdge, withPlace, onProgress, isCancelled } = options;
    const { engine } = this.#requireScreen();
    const source = this.#source;
    if (!source || source === 'chart') {
      throw new AppError({ code: 'NO_IMAGE', stage: 'export', message: 'no photo is open' });
    }
    // Not what is on the canvas, which can be the unedited photo.
    engine.setParams(JSON.stringify(this.state.params));
    const { place, ...others } = source.shot;
    const shot = JSON.stringify({ ...others, place: withPlace ? place : null });
    // Leaves the memory to the export. The next frame starts it again.
    this.#closeup.show(null);
    // The browser can move blobs out of the memory.
    const parts: Blob[] = [];
    try {
      engine.startExport(source.samples, longEdge, shot);
      while (!isCancelled()) {
        const bytes = await engine.exportNext();
        if (!bytes) return new Blob(parts, { type: 'image/jpeg' });
        if (bytes.length > 0) parts.push(new Blob([bytes as Uint8Array<ArrayBuffer>]));
        onProgress(engine.exportProgress());
      }
      return null;
    } catch (thrown) {
      await this.#throwLoss(engine);
      throw thrown;
    } finally {
      engine.endExport();
    }
  }

  /**
   * A lost device breaks what runs on it first and is reported a moment later.
   * The loss is the error that matters.
   */
  async #throwLoss(engine: EngineScreen['engine']): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
    engine.check();
  }

  /**
   * Runs one action after the other, and records how it ended. When the device
   * is lost on the way, this builds a new one and brings the photo back.
   */
  #run(stage: string, action: () => Promise<void>): Promise<void> {
    const result = this.#queue.then(async () => {
      this.store.set({ busy: true });
      this.#closeup.pause();
      try {
        await action();
        this.store.set({ error: null });
      } catch (thrown) {
        await this.#handleFailure(toAppError(thrown, stage));
      } finally {
        this.store.set({ busy: false });
        // The device may have been lost while the action did not use it.
        this.#checkDevice();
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
      this.store.set({ error: null });
    } catch (thrown) {
      this.#fail(toAppError(thrown, 'recover'));
    }
  }

  #close(): void {
    this.#closeup.forget();
    this.#screen?.close();
    this.#screen = null;
    this.#loaded = false;
    this.#histogram.running = false;
    this.store.set({ gpu: null });
  }

  /** Replaces the engine and brings the photo back. */
  async #open(backend: Backend): Promise<void> {
    this.#close();
    const screen = await this.around.openScreen(backend);
    this.#screen = screen;
    this.store.set({ gpu: screen.gpu });
    this.#host?.append(screen.canvas);
    if (this.#source) await this.#loadSource();
  }

  async #replaceSource(source: Decoded | 'chart'): Promise<void> {
    this.#source = source;
    try {
      await this.#loadSource();
    } catch (thrown) {
      // After a lost device the photo is loaded again.
      if (!isDeviceLost(thrown)) this.#source = null;
      throw thrown;
    }
  }

  /** The engine may still have the photo, but nothing is drawn from it anymore. */
  #unload(): void {
    this.#loaded = false;
    this.#drawn = null;
    this.#histogram.running = false;
    this.#closeup.forget();
    this.#section = null;
    this.store.set({ photo: null, size: null, fullSize: null, section: null, histogram: null });
  }

  async #loadSource(): Promise<void> {
    const { engine } = this.#requireScreen();
    const source = this.#source;
    this.#unload();
    if (source === 'chart') {
      engine.loadChart();
    } else if (source) {
      const { info, infoJson, samples } = source;
      try {
        await engine.loadPhoto(info.kind, infoJson, samples, this.#previewLongEdge);
      } catch (thrown) {
        await this.#throwLoss(engine);
        throw thrown;
      }
      const [asShotTemperature = 0, asShotTint = 0] = engine.asShotLight() ?? [];
      const photo = info.kind === 'raw' ? { ...info, asShotTemperature, asShotTint } : info;
      this.store.set({ photo });
    }
    this.#loaded = true;
    try {
      this.#draw();
    } catch (thrown) {
      // The photo is fine. The next frame reports the parameters again.
      if (toAppError(thrown, 'render').code !== 'PARAMS_INVALID') throw thrown;
      // Unlike drawing, this does not need parameters that fit the photo.
      if (source) this.store.set(this.#sizes(true));
    }
  }

  #requireScreen(): EngineScreen {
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
      if (this.state.busy || !this.#loaded) return;
      try {
        this.#draw();
        this.#meter.record(now);
        const { error } = this.state;
        this.store.set({
          updateRate: this.#meter.rate,
          error: error?.code === 'PARAMS_INVALID' ? null : error,
        });
      } catch (thrown) {
        this.#recoverOrFail(toAppError(thrown, 'render'));
      }
    });
  }

  #draw(): void {
    const { engine } = this.#requireScreen();
    const { comparing, cropping, photo } = this.state;
    const { crop } = this.state.params;
    const params = comparing ? { ...initialParams(kindOf(this.state)), crop } : this.state.params;
    engine.setParams(JSON.stringify(params));
    const shown = params.masks.findIndex(({ id }) => id === this.#shownMask);
    engine.showMask(shown < 0 ? undefined : shown);
    const whole = cropping && photo !== null;
    // Of a crop, the whole photo only has what is left here. So it stays while
    // the user drags the frame or turns the photo.
    const flipAndTurns = { flip: crop?.flip ?? false, turns: crop?.turns ?? 0 };
    const drawn = JSON.stringify(whole ? { ...params, crop: flipAndTurns, whole } : params);
    const isChanged = drawn !== this.#drawn;
    if (isChanged || !whole) {
      this.#present(whole, isChanged);
      this.#drawn = drawn;
      this.draws++;
    }
    // Looking somewhere else counts the same pixels.
    if (isChanged || !this.#section) this.#histogram.outdated = true;
    this.#scheduleHistogram();
  }

  #present(whole: boolean, isChanged: boolean): void {
    const { engine } = this.#requireScreen();
    const before = this.state;
    const sizes = isChanged ? this.#sizes(whole) : before;
    // Another crop has other places. The page chooses one after this frame.
    if (whole || !sameSize(sizes.fullSize, before.fullSize)) this.#section = null;
    const section = this.#section;
    if (section) {
      engine.presentView(new Float64Array(section.area), section.width, section.height);
    } else {
      engine.present(whole);
    }
    const isSame =
      section === before.section &&
      sameSize(sizes.size, before.size) &&
      sameSize(sizes.fullSize, before.fullSize);
    if (!isSame) this.store.set({ size: sizes.size, fullSize: sizes.fullSize, section });
    this.#showCloseup(section);
  }

  /** Has the visible part computed. The preview has too few pixels for it. */
  #showCloseup(section: Section | null): void {
    const { engine } = this.#requireScreen();
    const { params } = this.state;
    const source = this.#source;
    if (!section) {
      this.#closeup.show(null);
    } else if (source && source !== 'chart') {
      const crop = JSON.stringify(params.crop);
      const { samples, info } = source;
      const rowLength = info.width * (info.kind === 'raw' ? 1 : 3);
      this.#closeup.show({ engine, section, crop, samples, rowLength });
    }
  }

  #sizes(whole: boolean): { size: Size; fullSize: Size | null } {
    const { engine } = this.#requireScreen();
    const toSize = ([width = 0, height = 0]: Uint32Array): Size => ({ width, height });
    const size = toSize(engine.outputSize(whole));
    // The chart has no other pixels than those of the preview.
    const fullSize = this.state.photo ? toSize(engine.fullSize(null)) : null;
    return { size, fullSize };
  }

  #scheduleHistogram(): void {
    const status = this.#histogram;
    if (status.scheduled || status.watchers === 0) return;
    status.scheduled = true;
    requestAnimationFrame(() => {
      status.scheduled = false;
      this.#updateHistogram();
    });
  }

  /** Asks the GPU for a new histogram, or whether the last one is done. */
  #updateHistogram(): void {
    const status = this.#histogram;
    // Every action ends with a new frame, which comes back here.
    if (this.state.busy || !this.#loaded) return;
    try {
      const { engine } = this.#requireScreen();
      if (status.running) {
        const bins = engine.takeHistogram();
        if (bins) {
          status.running = false;
          const part = (i: number) => bins.subarray(i * BINS, (i + 1) * BINS);
          const display: Histogram['display'] = [part(0), part(1), part(2)];
          const curveInput = { all: part(3), red: part(4), green: part(5), blue: part(6) };
          this.store.set({ histogram: { display, curveInput } });
        }
      } else if (status.outdated) {
        engine.startHistogram();
        status.outdated = false;
        status.running = true;
      }
    } catch (thrown) {
      status.running = false;
      this.#recoverOrFail(toAppError(thrown, 'histogram'));
      return;
    }
    if (status.running || status.outdated) this.#scheduleHistogram();
  }

  #checkDevice(): void {
    if (this.state.busy || !this.#screen) return;
    try {
      this.#screen.engine.check();
    } catch (thrown) {
      this.#recoverOrFail(toAppError(thrown, 'gpu'));
    }
  }

  /** For errors outside of an action. */
  #recoverOrFail(error: AppError): void {
    const screen = this.#screen;
    if (error.code === 'GPU_DEVICE_LOST' && screen) {
      void this.#run('recover', () => this.#rebuild(screen, error));
    } else if (error.code !== 'PARAMS_INVALID' && this.#closeup.giveUp()) {
      // Whoever asks first gets the errors of the GPU. Most likely, there was not
      // enough memory for the closeup.
      this.#keepPreview(error);
    } else {
      this.#fail(error);
    }
  }

  /** The closeup did not work, but everything else does. */
  #keepPreview(error: AppError): void {
    this.#remember(error);
    this.#requestDraw();
  }

  /** Builds a new engine, on WebGL2 when the old backend does not hold. */
  async #rebuild(lost: EngineScreen, error: AppError): Promise<void> {
    // Two checks can notice the same loss.
    if (this.#screen !== lost) return;
    // Or the zoom, which stays, would lose the new one in the same way.
    this.#closeup.giveUp();
    const relapsed = performance.now() - this.#lastLoss < RELAPSE_MS;
    this.#lastLoss = performance.now();
    this.store.set({ deviceLosses: this.state.deviceLosses + 1 });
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
      this.#remember(toAppError(thrown, 'recover'));
      // That the device was lost says more than that no other one is there.
      throw error;
    }
  }

  #fail(error: AppError): void {
    const shown = this.state.error;
    this.store.set({ error: error.toJSON() });
    // Dragging a slider repeats the same error on every frame.
    if (shown?.code !== error.code || shown.message !== error.message) this.#remember(error);
  }

  #remember(error: AppError): void {
    console.warn(error.code, error.stage, error.message);
    const entry = { ...error.toJSON(), at: new Date().toISOString() };
    const recentErrors = [entry, ...this.state.recentErrors].slice(0, KEPT_ERRORS);
    this.store.set({ recentErrors });
  }
}
