// What a reload of the library would interrupt, see offline/holding.ts.
import type { Settled } from '../device/photos.ts';
import type { ExportState } from '../export.ts';
import type { ImportStatus } from '../import/status.ts';
import type { Holding } from '../offline/holding.ts';

export function describeEditHolding(
  settled: Settled,
  { step, saved, shared }: Pick<ExportState, 'step' | 'saved' | 'shared'>,
): Holding | null {
  if (settled === 'stuck') return { text: '有步驟還沒有存起來', isStuck: true };
  if (step === 'running') return { text: '正在匯出照片', isStuck: false };
  // It only exists in this page, until someone saves or shares it.
  if (step === 'done' && !saved && !shared) return { text: '匯出的照片還沒有存', isStuck: true };
  return settled === 'storing' ? { text: '正在存好步驟', isStuck: false } : null;
}

/** Uploads are not among them, because they go on after a reload. */
export function describeImportHolding({
  copying,
  confirming,
  choosingLightroom,
  missed,
}: Pick<ImportStatus, 'copying' | 'confirming' | 'choosingLightroom' | 'missed'>): Holding | null {
  if (confirming) return { text: '正在選要匯入的照片', isStuck: true };
  if (choosingLightroom) return { text: '正在選 Lightroom 的資料夾', isStuck: true };
  if (copying?.running) {
    const { photos, photosDone } = copying;
    return { text: `正在匯入照片（${photosDone} / ${photos}）`, isStuck: false };
  }
  // Only this page knows which ones, and someone may be about to clear the card.
  return missed.length > 0 ? { text: `有 ${missed.length} 個檔案沒有匯入`, isStuck: true } : null;
}
