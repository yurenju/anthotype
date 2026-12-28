import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { editor } from '../app.ts';
import { boxOf, originalSize, turnedSize } from '../crop.ts';
import type { Decoded, Samples } from '../decoder.ts';
import type { Editor, EngineScreen } from '../editor.ts';
import type { Backend } from '../engine.ts';
import type { Params, PhotoKind } from '../params.ts';
// The edit page without a GPU, a decoder and elements. The engine only knows
// what was asked of it: whether the picture is right is tested in Rust.
import { nextFrame } from './browser.ts';

/** 96 x 64 pixels. */
export const PHOTO: { crop: { width: number; height: number }; orientation: number } = {
  crop: { width: 96, height: 64 },
  orientation: 1,
};
/** Pieces of an export. The last one is only the end. */
const PIECES = 4;
/** Pieces of a closeup. */
export const CLOSEUP = 3;
/** What the photo says about the shot. */
export const SHOT = { model: 'Synthetic', time: '2026:06:18 08:47:35', place: null as unknown };
export const AS_SHOT = { temperature: 5503.7, tint: 9.2 };

/** Like Rust, which throws JSON. */
export const refuse = (code: ErrorCode): never => {
  // oxlint-disable-next-line typescript/only-throw-error
  throw JSON.stringify({ code, stage: 'test', message: code });
};

export class FakeScreen {
  readonly canvas = { width: PHOTO.crop.width, height: PHOTO.crop.height } as HTMLCanvasElement;
  readonly gpu;
  isLost = false;
  isClosed = false;
  /** Something went wrong in the background. Whoever asks first hears of it. */
  fault: ErrorCode | null = null;
  /** What is on the canvas. */
  shown: { params: Params; whole: boolean; section?: number[] } | null = null;
  /** The mask that is painted over it. */
  mask: number | undefined;
  /** Pieces of the closeup that are computed, or null without one. */
  pieces: number | null = null;
  #params: Params | null = null;
  #kind: PhotoKind | null = null;
  readonly #gpus: Gpus;
  #export: { longEdge: number | null; shot: unknown; done: number } | null = null;

  constructor(backend: Backend, gpus: Gpus) {
    this.gpu = { backend, name: 'fake', driver: '', maxTextureSize: 4096, maxBufferSize: 1e9 };
    this.#gpus = gpus;
  }
  loseDevice(): void {
    this.isLost = true;
  }
  close(): void {
    this.isClosed = true;
  }

  readonly #check = (): void => {
    if (this.isLost) refuse('GPU_DEVICE_LOST');
    const { fault } = this;
    this.fault = null;
    if (fault) refuse(fault);
  };
  readonly engine = {
    check: this.#check,
    loadChart: this.#check,
    loadPhoto: async (kind: PhotoKind) => {
      await this.#gpus.whileLoading?.();
      if (this.isLost) {
        // A lost device breaks what runs on it first, and is reported a moment later.
        this.isLost = false;
        setTimeout(() => (this.isLost = true));
        refuse('GPU_FAILED');
      }
      if (this.#gpus.tooSmall.has(this.gpu.backend)) refuse('IMAGE_TOO_LARGE');
      this.#kind = kind;
    },
    asShotLight: () =>
      this.#kind === 'raw' ? new Float64Array([AS_SHOT.temperature, AS_SHOT.tint]) : undefined,
    setParams: (json: string) => {
      this.#check();
      const params = JSON.parse(json) as Params;
      const { whiteBalance } = params;
      // The matrix of some cameras gives less than no blue for such a light.
      if (whiteBalance.mode === 'custom' && whiteBalance.temperature < 2500) {
        refuse('PARAMS_INVALID');
      }
      if (whiteBalance.mode === (this.#kind === 'raw' ? 'relative' : 'custom')) {
        refuse('PARAMS_INVALID');
      }
      this.#params = params;
    },
    showMask: (index?: number) => {
      this.mask = index;
    },
    present: (whole: boolean) => {
      this.#check();
      if (this.#params) this.shown = { params: this.#params, whole };
    },
    presentView: (area: Float64Array, width: number, height: number) => {
      this.#check();
      if (!this.#params) return;
      this.shown = { params: this.#params, whole: false, section: [...area, width, height] };
    },
    startCloseup: () => {
      this.#check();
      if (this.#gpus.closeupProblem) refuse(this.#gpus.closeupProblem);
      this.#gpus.closeups++;
      this.pieces = 0;
    },
    nextCloseup: () => {
      this.#check();
      return (this.pieces ?? CLOSEUP) < CLOSEUP ? new Uint32Array([2, 5]) : undefined;
    },
    computeCloseup: (samples: Samples) => {
      this.#check();
      this.#gpus.closeupSamples = samples;
      this.pieces = (this.pieces ?? 0) + 1;
    },
    freeCloseup: () => {
      this.pieces = null;
    },
    outputSize: (whole: boolean) => {
      const crop = this.#params?.crop;
      const size = originalSize(PHOTO);
      if (!this.#kind) return new Uint32Array([0, 0]);
      const { width, height } =
        crop && !whole ? boxOf(crop, size) : turnedSize(size, crop?.turns ?? 0);
      return new Uint32Array([Math.round(width), Math.round(height)]);
    },
    readPixels: async () => {
      await new Promise(setImmediate);
      this.#check();
      return { width: 1, height: 1, rgba8: new Uint8Array(4), free() {} };
    },
    fullSize: (longEdge: number | null) => {
      const [width, height] = [...this.engine.outputSize(false)].map(
        (side) => side * this.#gpus.fullScale,
      ) as [number, number];
      const scale = Math.min(1, (longEdge ?? Infinity) / Math.max(width, height));
      return new Uint32Array([Math.round(width * scale), Math.round(height * scale)]);
    },
    startExport: (_samples: Uint16Array, longEdge: number | null, shot: string) => {
      this.#check();
      this.#export = { longEdge, shot: JSON.parse(shot), done: 0 };
    },
    exportNext: async () => {
      if (!this.#export) return;
      this.#export.done++;
      await this.#gpus.whileExporting?.(this.#export.done);
      this.#check();
      if (this.#export.done > PIECES) return;
      if (this.#export.done === 2) return new Uint8Array(this.#gpus.pieceBytes);
      // Which picture it is, instead of a JPEG.
      const { longEdge, shot, done } = this.#export;
      const text = done === 1 ? JSON.stringify({ longEdge, shot, params: this.#params }) : '';
      return new TextEncoder().encode(text);
    },
    exportProgress: () => (this.#export?.done ?? 0) / PIECES,
    endExport: () => {
      this.#export = null;
    },
    startHistogram: this.#check,
    takeHistogram: () => new Uint32Array(7 * 64),
    startPick: (x: number, y: number) => {
      this.#check();
      this.#gpus.picked = [x, y];
    },
    startColorPick: (x: number, y: number, width: number) => {
      this.#check();
      this.#gpus.pickedColors = [x, y, width];
    },
    takeColorPick: () => new Float64Array(this.#gpus.colors),
    takePick: () => new Float32Array(this.#gpus.tones),
  };
}

/** What this device has. */
class Gpus {
  readonly missing = new Set<Backend>();
  /** Backends that start, but cannot hold the photo. */
  readonly tooSmall = new Set<Backend>();
  /** All that were opened. */
  readonly screens: FakeScreen[] = [];
  whileLoading: (() => void | Promise<void>) | null = null;
  /** Pixels of the photo per pixel of the preview. */
  fullScale = 1;
  /** How many closeups were started. */
  closeups = 0;
  /** Why none can be started. */
  closeupProblem: ErrorCode | null = null;
  closeupSamples: Samples = new Uint16Array();
  /** Size of the second piece of an export. */
  pieceBytes = 0;
  /** Gets the number of the piece, from 1. */
  whileExporting: ((piece: number) => void | Promise<void>) | null = null;
  /** Where someone pressed, as a share of the photo. */
  picked = [0, 0];
  /** The brightness of the place that someone presses: all, red, green, blue. */
  tones = [0.5, 0.5, 0.5, 0.5];
  /** Where someone looked for colors, and the width of the place. */
  pickedColors = [0, 0, 0];
  /** How much of each color is there, from red to magenta. */
  colors = [0, 0, 0, 0, 0, 0, 0, 0];

  open = async (backend: Backend): Promise<EngineScreen> => {
    if (this.missing.has(backend)) refuse('GPU_UNAVAILABLE');
    const screen = new FakeScreen(backend, this);
    this.screens.push(screen);
    return screen as unknown as EngineScreen;
  };
  get screen(): FakeScreen {
    return this.screens.at(-1) as FakeScreen;
  }
}

export let gpus = new Gpus();
/** Why the next file cannot be read, what its decoder waits for, and what it is. */
export const file: {
  problem: ErrorCode | null;
  before: Promise<void> | null;
  kind: PhotoKind;
} = {
  problem: null,
  kind: 'raw',
  before: null,
};

const tryDecodePhoto = async (): Promise<Result<Decoded>> => {
  if (file.before) await file.before;
  if (file.problem) {
    return failed(new AppError({ code: file.problem, stage: 'decode', message: '' }));
  }
  const shot = { ...SHOT };
  const common = { make: 'Test', model: 'Synthetic', ...PHOTO, warnings: [] };
  if (file.kind === 'image') {
    const color = { profile: 'Display P3' };
    const info = { ...common, kind: file.kind, ...PHOTO.crop, color };
    return ok({ info, infoJson: '{}', shot, samples: new Uint8Array(96 * 64 * 3) });
  }
  const info = {
    ...{ ...common, kind: file.kind, width: 100, height: 70 },
    asShot: { source: 'whiteXy', neutral: [], whiteXy: [0.33, 0.34] },
    baselineExposure: 0,
  };
  return ok({ info, infoJson: '{}', shot, samples: new Uint16Array(100 * 70) });
};

/** Lets everything happen that is already under way, and draws. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
  nextFrame();
}

/** Gives an editor what it needs. All of them share the GPUs. */
export function connect(editor: Editor): void {
  editor.connect({
    openScreen: (wanted) => gpus.open(wanted),
    tryDecodePhoto,
    // Straight lines between the points.
    curveOutputs: (points, inputs) =>
      inputs.map((input) => {
        const next = points.findIndex(([x]) => x >= input);
        const [to, from] = [points[next] ?? points.at(-1), points[next - 1]];
        if (!to) return input;
        if (!from) return to[1];
        return from[1] + ((to[1] - from[1]) * (input - from[0])) / (to[0] - from[0]);
      }),
  });
}

/** Starts the engine. The page keeps its photo and edits until another is opened. */
export async function openPage(backend: Backend | null = 'webgpu'): Promise<void> {
  gpus = new Gpus();
  Object.assign(file, { problem: null, kind: 'raw' });
  connect(editor);
  await editor.start(backend);
}

export async function openPhoto(
  name = 'photo.dng',
  fullScale = 1,
  kind: PhotoKind = 'raw',
): Promise<void> {
  await openPage();
  file.kind = kind;
  gpus.fullScale = fullScale;
  await editor.loadFile(new File([], name));
  await settle();
}

export const params = () => editor.state.params;
export const steps = () => editor.state.history.steps.map(({ name }) => name);
export const toLevels = (value = 0) => Math.round(value * 255);

type Place = readonly [x: number, y: number];
interface PressOptions {
  id?: number;
  pointerType?: 'mouse' | 'touch';
  timeStamp?: number;
}

/** The fields of a pointer event that the page reads. */
const pointer = ([clientX, clientY]: Place, options: PressOptions = {}) => ({
  ...{ clientX, clientY, button: 0, pointerId: options.id ?? 1 },
  ...{ pointerType: options.pointerType ?? 'mouse', timeStamp: options.timeStamp ?? 0 },
  currentTarget: { setPointerCapture() {} },
});

type Events = Record<
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel',
  (event: never) => void
>;
/** For elements with the handlers of `dragEvents`, which are asked for every time. */
export class Hand {
  readonly #events: () => Events;
  readonly pointerType;
  #time = 0;

  constructor(events: () => Events, pointerType: 'mouse' | 'touch' = 'mouse') {
    this.#events = events;
    this.pointerType = pointerType;
  }
  #send(name: keyof Events, at: Place): void {
    const { pointerType } = this;
    const handler: (event: unknown) => void = this.#events()[name] as never;
    handler(pointer(at, { pointerType, timeStamp: this.#time }));
  }
  down = (at: Place): void => this.#send('onPointerDown', at);
  move = (at: Place): void => this.#send('onPointerMove', at);
  up = (at: Place): void => this.#send('onPointerUp', at);
  cancel = (at: Place): void => this.#send('onPointerCancel', at);
  /** A second one right after it is a double tap. */
  tap(at: Place): void {
    this.down(at);
    this.up(at);
    this.#time += 100;
  }
  drag(from: Place, to: Place): void {
    this.down(from);
    this.move([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
    this.move(to);
    this.up(to);
    this.#time += 1000;
  }
  wait(): void {
    this.#time += 1000;
  }
}

export const keyEvent = (key: string, change: Partial<KeyboardEvent> = {}) =>
  ({ key, preventDefault() {}, ...change }) as never;

/**
 * The area with the photo. Places count from its middle. With 36 pixels around
 * it, the photo is 960 x 640, so one of its pixels is ten here.
 */
export class FakeStage extends EventTarget {
  readonly clientWidth = 1032;
  readonly clientHeight = 712;
  readonly style = { cursor: '' };
  /** Where the photo is, as the page has set it. */
  readonly photo = { style: {} as Record<string, string> };

  getBoundingClientRect = () => ({ left: 0, top: 0, width: 1032, height: 712 });
  setPointerCapture(): void {}
  /** Nothing here is a button. */
  closest = () => null;

  #send(type: string, [x, y]: Place, options?: PressOptions | object): void {
    const event = new Event(type, { cancelable: true });
    const fields = pointer([x + 516, y + 356], options as PressOptions);
    for (const [name, value] of Object.entries({ ...fields, ...options })) {
      Object.defineProperty(event, name, { value });
    }
    this.dispatchEvent(event);
  }
  down = (at: Place, options?: PressOptions) => this.#send('pointerdown', at, options);
  move = (at: Place, options?: PressOptions) => this.#send('pointermove', at, options);
  up = (at: Place, options?: PressOptions) => this.#send('pointerup', at, options);
  cancel = (at: Place, options?: PressOptions) => this.#send('pointercancel', at, options);
  wheel = (at: Place, deltaY: number) =>
    this.#send('wheel', at, { deltaY, deltaMode: 0, ctrlKey: false });
  drag(from: Place, to: Place): void {
    this.down(from);
    this.move([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
    this.move(to);
    this.up(to);
  }
  /** Two fingers, at the same distance from the middle. */
  pinch(from: number, to: number): void {
    const finger = (id: number) => ({ id, pointerType: 'touch' as const });
    this.down([-from / 2, 0], finger(1));
    this.down([from / 2, 0], finger(2));
    this.move([-to / 2, 0], finger(1));
    this.move([to / 2, 0], finger(2));
    this.up([-to / 2, 0], finger(1));
    this.up([to / 2, 0], finger(2));
  }
}
