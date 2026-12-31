// What the button for the backup says. On its own, because the button is there
// from the start; `describe.ts` comes with the panel.
import type { ErrorCode } from '../../../shared/errors.ts';
import type { ImportStatus } from './status.ts';

/** What the library knows about photos that are not backed up. */
export interface LibraryStatus {
  photos: number;
  /** The server has said during this visit that the list is complete. */
  confirmed: boolean;
  /** Why it has not. */
  error: ErrorCode | null;
  /** Photos that wait on another device. */
  waitingElsewhere: number;
}

export interface Label {
  icon: 'cloud' | 'alert' | 'check' | 'upload' | 'pause';
  text: string;
}

/** The button. Always says the worst first, and `已備份` only when that is known to be true. */
export function describeButton(status: ImportStatus, library: LibraryStatus): Label {
  const { uploading, copying, missed, problem, paused, lightroom } = status;
  if (copying?.running) return { icon: 'upload', text: '匯入中' };
  if (missed.length) return { icon: 'alert', text: `${missed.length} 個沒匯入` };
  if (problem) return { icon: 'alert', text: '備份有問題' };
  if (!uploading) return { icon: 'cloud', text: '備份' };
  const { busy, photos, photosDone, failed, withoutImages } = uploading;
  if (busy) {
    return paused
      ? { icon: 'pause', text: '暫停' }
      : { icon: 'upload', text: `${photosDone} / ${photos}` };
  }
  if (failed.length) return { icon: 'alert', text: `${failed.length} 個失敗` };
  if (lightroom && lightroom.state !== 'done') {
    const { state, trouble, photos, photosDone } = lightroom;
    if (state !== 'running') return { icon: 'pause', text: '已暫停' };
    // So many that what is left says more than what is done. After that, only marks
    // are left.
    const left = photos - photosDone;
    const text = left > 0 ? left.toLocaleString('en-US') : '匯入中';
    return { icon: trouble ? 'alert' : 'upload', text };
  }
  // The list may be old, and other devices may have added photos since then.
  if (!library.confirmed) return { icon: 'cloud', text: '備份' };
  if (library.waitingElsewhere) {
    return { icon: 'upload', text: `${library.waitingElsewhere} 張未備份` };
  }
  if (withoutImages.length) return { icon: 'alert', text: `${withoutImages.length} 張缺預覽` };
  return { icon: 'check', text: '已備份' };
}
