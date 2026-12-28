import type { ErrorCode } from '../../shared/errors.ts';
import type { Editor } from './editor.ts';
import { ERROR_TEXTS } from './errors.ts';
import { Store } from './store.ts';
import type { Size } from './view.ts';

/** Of the small size. */
export const SMALL_EDGE = 2048;

/** The choice about the place, on this device. Without it, there is none in a file. */
const PLACE_KEY = 'anthotype.export-place';

/** Chrome on Android refuses to share more, and only says so afterwards. */
const MAX_SHARED_BYTES = 50 * 1024 * 1024;

export type ExportSize = 'full' | 'small';

export interface ExportState {
  step: 'closed' | 'choose' | 'running' | 'failed' | 'done';
  size: ExportSize;
  /** What the sizes are for this photo. Small is null when full is not larger. */
  sizes: { full: Size; small: Size | null };
  /** Whether the original says where it was taken. */
  hasPlace: boolean;
  /** Whether someone wants the place in the file. */
  wantsPlace: boolean;
  /** From 0 to 1. */
  progress: number;
  /** Until the piece that is being computed is over. */
  cancelling: boolean;
  problem: ErrorCode | null;
  file: File | null;
  /** Whether the system can hand the file to another app. */
  canShare: boolean;
  /** After sharing went wrong. Changing one's mind is not that. */
  shareFailed: boolean;
  /** Whether the file was handed to the downloads. */
  saved: boolean;
  /** Another app has got the file. */
  shared: boolean;
}

const NOTHING: ExportState = {
  step: 'closed',
  size: 'full',
  sizes: { full: { width: 0, height: 0 }, small: null },
  hasPlace: false,
  wantsPlace: false,
  progress: 0,
  cancelling: false,
  problem: null,
  file: null,
  canShare: false,
  shareFailed: false,
  saved: false,
  shared: false,
};

/**
 * The name of the original with another ending. Never the same name, so that
 * nobody replaces the original with the export.
 */
export function exportName(original: string): string {
  const stem = original.replace(/(?<=.)\.[^.]*$/, '') || 'photo';
  const name = `${stem}.jpg`;
  // Windows and macOS do not tell apart `a.jpg` and `a.JPG`.
  return name.toLowerCase() === original.toLowerCase() ? `${stem}-edited.jpg` : name;
}

/** What went wrong and what to do now, below "nothing was exported". */
export function describeProblem(code: ErrorCode, canShrink: boolean): string {
  const smaller = '可以改用比較小的尺寸';
  if (code === 'OUT_OF_MEMORY' || code === 'GPU_OUT_OF_MEMORY') {
    const next = canShrink ? smaller : '請關掉其他分頁或程式，再試一次';
    return `記憶體不夠算這麼大的照片。調整都還在，${next}。`;
  }
  if (code === 'IMAGE_TOO_LARGE' && canShrink) return `照片太大。調整都還在，${smaller}。`;
  const next = canShrink ? `可以再試一次，或${smaller.slice(2)}` : '可以再試一次';
  const reason = code === 'GPU_DEVICE_LOST' ? '顯示卡中斷過，已經恢復' : ERROR_TEXTS[code].title;
  return `${reason}。調整都還在，${next}。`;
}

/** What the browser does with a finished file. Unit tests replace it. */
export interface ExportSurroundings {
  save(file: File): void;
  canShare(file: File): boolean;
  /** Rejects with an AbortError when someone closes the menu. */
  share(file: File): Promise<void>;
}

/** The steps from choosing a size to a saved file. */
export class Exporter {
  readonly store = new Store<ExportState>(NOTHING);
  readonly #editor: Editor;
  readonly #around: ExportSurroundings;

  constructor(editor: Editor, around: ExportSurroundings) {
    this.#editor = editor;
    this.#around = around;
  }

  get state(): ExportState {
    return this.store.get();
  }
  get isOpen(): boolean {
    return this.state.step !== 'closed';
  }
  /** Whether a smaller picture may work where this one did not. */
  get canShrink(): boolean {
    return this.state.size === 'full' && this.state.sizes.small !== null;
  }

  /** Needs a photo that can be edited. */
  open(): void {
    const full = this.#editor.exportSize(null);
    const isLarger = Math.max(full.width, full.height) > SMALL_EDGE;
    const small = isLarger ? this.#editor.exportSize(SMALL_EDGE) : null;
    this.store.set({
      ...NOTHING,
      step: 'choose',
      sizes: { full, small },
      hasPlace: this.#editor.hasPlace,
      wantsPlace: localStorage.getItem(PLACE_KEY) === 'yes',
    });
  }

  /** Also throws the file away. An export has to be cancelled first. */
  close(): void {
    if (this.state.step !== 'running') this.store.set(NOTHING);
  }

  choose(size: ExportSize): void {
    this.store.set({ size });
  }

  /** Also counts for the next photos, until it is changed. */
  setWantsPlace(wantsPlace: boolean): void {
    localStorage.setItem(PLACE_KEY, wantsPlace ? 'yes' : 'no');
    this.store.set({ wantsPlace });
  }

  /** With `saveAtOnce`, nobody has to press a button for the finished file. */
  async start(saveAtOnce: boolean): Promise<void> {
    if (!this.isOpen || this.state.step === 'running') return;
    this.store.set({ step: 'running', progress: 0, cancelling: false, problem: null });
    const result = await this.#editor.tryExport({
      longEdge: this.state.size === 'small' ? SMALL_EDGE : null,
      withPlace: this.state.wantsPlace,
      onProgress: (progress) => this.store.set({ progress }),
      isCancelled: () => this.state.cancelling,
    });
    const { gpu, photo } = this.#editor.state;
    if (!gpu || !photo) {
      // The page itself says what to do.
      this.store.set(NOTHING);
      return;
    }
    if (!result.ok && !this.state.cancelling) {
      this.store.set({ step: 'failed', problem: result.error.code });
      return;
    }
    if (this.state.cancelling || !result.ok || !result.value) {
      this.store.set({ step: 'choose' });
      return;
    }
    const name = exportName(this.#editor.fileName);
    const file = new File([result.value], name, { type: result.value.type });
    const canShare = file.size <= MAX_SHARED_BYTES && this.#around.canShare(file);
    this.store.set({ step: 'done', file, canShare });
    if (saveAtOnce) this.save();
  }

  startSmaller(saveAtOnce: boolean): Promise<void> {
    this.choose('small');
    return this.start(saveAtOnce);
  }

  /** Takes effect after the piece that is being computed. */
  cancel(): void {
    if (this.state.step === 'running') this.store.set({ cancelling: true });
  }

  save(): void {
    const { file } = this.state;
    if (!file) return;
    this.#around.save(file);
    this.store.set({ saved: true, shareFailed: false });
  }

  /** Opens the menu of the system with other apps. */
  async share(): Promise<void> {
    const { file } = this.state;
    if (!file) return;
    this.store.set({ shareFailed: false });
    try {
      await this.#around.share(file);
      if (this.state.file === file) this.store.set({ shared: true });
    } catch (thrown) {
      const name = thrown instanceof Error ? thrown.name : '';
      // The menu was closed, or is still open from the press before.
      if (name === 'AbortError' || name === 'InvalidStateError') return;
      this.#editor.recordBug(new Error(`sharing failed: ${name}`));
      if (this.state.file === file) this.store.set({ shareFailed: true });
    }
  }
}
