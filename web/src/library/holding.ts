// What a reload of the library would interrupt, see offline/holding.ts.
import type { Settled } from '../device/photos.ts';
import type { ExportState } from '../export.ts';
import type { ImportStatus } from '../import/status.ts';
import type { Holding } from '../offline/holding.ts';

export function describeEditHolding(
  settled: Settled,
  { step, saved }: Pick<ExportState, 'step' | 'saved'>,
): Holding | null {
  if (settled === 'stuck') return { text: '有步驟還沒有存起來', isStuck: true };
  if (step === 'running') return { text: '正在匯出照片', isStuck: false };
  // It only exists in this page, until someone saves or shares it.
  if (step === 'done' && !saved) return { text: '匯出的照片還沒有存', isStuck: true };
  return settled === 'storing' ? { text: '正在存好步驟', isStuck: false } : null;
}

/** Uploads are not among them, because they go on after a reload. */
export function describeImportHolding({
  copying,
  confirming,
}: Pick<ImportStatus, 'copying' | 'confirming'>): Holding | null {
  if (confirming) return { text: '正在選要匯入的照片', isStuck: true };
  if (!copying?.running) return null;
  const { photos, photosDone } = copying;
  return { text: `正在匯入照片（${photosDone} / ${photos}）`, isStuck: false };
}
