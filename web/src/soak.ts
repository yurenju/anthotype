import { type Editor, kindOf } from './editor.ts';
import type { Backend } from './engine.ts';
import { newLinear, newRadial } from './masks.ts';
import { UpdateMeter } from './meter.ts';
import {
  completeAmounts,
  completeMix,
  type CurvePoint,
  type Mask,
  MOST_MASKS,
  MOST_SHAPES,
  type Params,
  type PhotoKind,
} from './params.ts';
import { Store } from './store.ts';

const STORAGE_KEY = 'anthotype.soak';
export const SOAK_MS = 5 * 60_000;
/** Length of the parts whose speed is reported separately. */
const WINDOW_MS = 10_000;

export interface SoakResult {
  outcome: 'running' | 'finished' | 'stopped';
  backend: Backend | null;
  model: string | null;
  startedAt: string;
  durationMs: number;
  elapsedMs: number;
  updates: number;
  perSecond: number;
  /** Speed of the slowest part, to see a device that gets hot and slow. */
  slowestPerSecond: number | null;
  longestGapMs: number;
  /** Time in the background, where browsers stop drawing. Not measured. */
  hiddenMs: number;
  deviceLosses: number;
  errors: string[];
}

/**
 * The last test. One that is still "running" after the page was opened again
 * shows how far it got before the system closed the page.
 */
function savedSoak(): SoakResult | null {
  const json = localStorage.getItem(STORAGE_KEY);
  return json ? JSON.parse(json) : null;
}

/** A curve with its middle moved up or down. */
const bent = (by: number): CurvePoint[] => [
  [0, 0],
  [0.5, 0.5 + by],
  [1, 1],
];

/** As many masks and shapes as there can be, side by side, with something in every slider. */
const manyMasks = (wave: (speed: number) => number): Mask[] =>
  Array.from({ length: MOST_MASKS }, (_, i) => {
    const amount = Math.round(40 * wave(0.4 + i / 20));
    const x = i / MOST_MASKS;
    return {
      id: `${i}`,
      number: i + 1,
      enabled: true,
      shapes: Array.from({ length: MOST_SHAPES / MOST_MASKS }, (_, part) =>
        part % 2 === 0
          ? newLinear([x, 0.2], [x + 0.1, 0.8])
          : { ...newRadial({ center: [x, 0.5], radius: [0.2, 0.1], angle: 30 }), op: 'subtract' },
      ),
      amounts: completeAmounts({
        ...{ exposure: amount / 100, contrast: amount, highlights: amount, shadows: -amount },
        ...{ whites: amount, blacks: -amount, temperature: amount, tint: -amount },
        ...{ saturation: amount, texture: -amount, clarity: amount, dehaze: -amount },
      }),
    };
  });

/** Every slider in motion. Images have no light in kelvin. */
export function wavingParams(kind: PhotoKind, seconds: number): Omit<Params, 'crop'> {
  // Slow waves with different periods, so the combinations keep changing.
  const wave = (speed: number) => Math.sin(seconds * speed);
  const tint = 50 * wave(0.7);
  return {
    version: 1,
    exposure: 2 * wave(1.3),
    whiteBalance:
      kind === 'raw'
        ? { mode: 'custom', temperature: 6000 + 3000 * wave(0.9), tint }
        : { mode: 'relative', temperature: 50 * wave(0.9), tint },
    // Whole numbers, like the sliders. All of them are rarely 0.
    contrast: Math.round(60 * wave(1.1)),
    highlights: Math.round(100 * wave(0.8)),
    shadows: Math.round(100 * wave(0.6)),
    whites: Math.round(80 * wave(1.2)),
    blacks: Math.round(80 * wave(1.4)),
    texture: Math.round(100 * wave(0.75)),
    clarity: Math.round(100 * wave(0.65)),
    dehaze: Math.round(100 * wave(0.55)),
    sharpen: Math.round(50 + 50 * wave(0.95)),
    denoise: Math.round(50 + 50 * wave(0.85)),
    vibrance: Math.round(60 * wave(0.5)),
    saturation: Math.round(40 * wave(1)),
    colorMix: completeMix({
      orange: { saturation: Math.round(80 * wave(0.72)) },
      green: { hue: Math.round(100 * wave(0.62)) },
      blue: { luminance: Math.round(80 * wave(0.52)) },
    }),
    curve: {
      all: bent(0.15 * wave(0.4)),
      red: bent(0.05 * wave(0.3)),
      green: bent(0.05 * wave(0.35)),
      blue: bent(0.05 * wave(0.45)),
    },
    masks: manyMasks(wave),
  };
}

/** Changes the parameters on every frame and saves the progress. */
async function runSoak(
  editor: Editor,
  durationMs: number,
  signal: AbortSignal,
  onProgress: (result: SoakResult) => void,
): Promise<SoakResult> {
  const before = editor.state;
  const result: SoakResult = {
    outcome: 'running',
    backend: before.gpu?.backend ?? null,
    model: before.photo?.model ?? null,
    startedAt: new Date().toISOString(),
    durationMs,
    elapsedMs: 0,
    updates: 0,
    perSecond: 0,
    slowestPerSecond: null,
    longestGapMs: 0,
    hiddenMs: 0,
    deviceLosses: 0,
    errors: [],
  };
  const save = () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(result));
    onProgress(result);
  };
  save();
  // Keeps the screen on. Not every browser has it, and it may be refused.
  const wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);

  let wasHidden = document.hidden;
  const onVisibility = () => {
    wasHidden ||= document.hidden;
  };
  document.addEventListener('visibilitychange', onVisibility);

  const start = performance.now();
  let last = start;
  let lastDraw = start;
  let lastSave = start;
  let draws = editor.draws;
  let part = new UpdateMeter(true);
  let partStart = start;
  let seenErrors = before.recentErrors[0]?.at ?? '';
  while (result.elapsedMs < durationMs && !signal.aborted) {
    const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    result.elapsedMs = Math.round(now - start);
    if (wasHidden) {
      // Browsers pause frames in the background, so this gap says nothing.
      wasHidden = document.hidden;
      result.hiddenMs += Math.round(now - last);
      part = new UpdateMeter(true);
      partStart = now;
      lastDraw = now;
    }
    last = now;
    if (editor.draws !== draws) {
      result.updates += editor.draws - draws;
      draws = editor.draws;
      result.longestGapMs = Math.max(result.longestGapMs, Math.round(now - lastDraw));
      lastDraw = now;
      part.record(now);
    }
    editor.setParams({
      ...wavingParams(kindOf(before), result.elapsedMs / 1000),
      crop: before.params.crop,
    });
    if (now - partStart >= WINDOW_MS) {
      const speed = part.rate?.perSecond ?? 0;
      result.slowestPerSecond = Math.min(result.slowestPerSecond ?? speed, speed);
      part = new UpdateMeter(true);
      partStart = now;
    }
    if (now - lastSave >= 1000) {
      lastSave = now;
      update();
      save();
    }
  }
  update();
  result.outcome = signal.aborted ? 'stopped' : 'finished';
  save();
  document.removeEventListener('visibilitychange', onVisibility);
  await wakeLock?.release();
  editor.setParams(before.params);
  return result;

  function update() {
    const state = editor.state;
    // Counts a pause that has not ended yet.
    result.longestGapMs = Math.max(result.longestGapMs, Math.round(last - lastDraw));
    const measured = (result.elapsedMs - result.hiddenMs) / 1000;
    result.perSecond = measured > 0 ? Math.round((result.updates / measured) * 10) / 10 : 0;
    result.backend = state.gpu?.backend ?? result.backend;
    result.deviceLosses = state.deviceLosses - before.deviceLosses;
    const fresh = state.recentErrors.filter((error) => error.at > seenErrors);
    result.errors = [...result.errors, ...fresh.map((e) => e.code)].slice(-20);
    seenErrors = fresh[0]?.at ?? seenErrors;
  }
}

/** The test as the page shows it. */
export class Soak {
  readonly store = new Store({ running: false, result: savedSoak() });
  #control: AbortController | null = null;
  readonly #editor: Editor;

  constructor(editor: Editor) {
    this.#editor = editor;
  }

  async start(durationMs = SOAK_MS): Promise<SoakResult> {
    const control = new AbortController();
    this.#control = control;
    this.store.set({ running: true });
    try {
      return await runSoak(this.#editor, durationMs, control.signal, (result) =>
        this.store.set({ result: { ...result } }),
      );
    } finally {
      this.store.set({ running: false });
    }
  }

  stop(): void {
    this.#control?.abort();
  }
}
