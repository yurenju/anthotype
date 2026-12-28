// What the page says about versions.
import type { UpdateState } from './updater.ts';

/**
 * Whether there is another version than this page. After a reload past the
 * stored files, the page can be newer than what the browser has ready.
 */
export const hasNewVersion = (
  { commit, files }: Pick<UpdateState, 'commit' | 'files'>,
  running: string,
): boolean => (commit === null ? files === 'ready' : commit !== running);

/** Below the version of this page. */
export function describeLatest(state: UpdateState, running: string): string {
  const { latest, commit, files } = state;
  if (latest === 'unreachable') return '沒有網路，查不到最新版本';
  if (latest !== 'known') return '檢查中…';
  if (!hasNewVersion(state, running)) return '已是最新';
  if (files === 'ready') return `最新版 ${commit}，已下載`;
  if (files === 'failed') return `最新版 ${commit}，沒有下載完`;
  return `最新版 ${commit}，下載中…`;
}

export interface Hint {
  text: string;
  /** From left to right. The first one is what most people want. */
  buttons: ('update' | 'hide' | 'cancel' | 'dismiss')[];
}

/** At the bottom of the screen. Null when there is nothing to say. */
export function describeHint(state: UpdateState, running: string): Hint | null {
  const { step, reason, obstacle, updatedTo, files, commit, latest, isHidden } = state;
  if (step === 'switching') return { text: reason ?? '更新中，步驟都存好了', buttons: [] };
  if (step === 'waiting') return { text: reason ?? '正在存好步驟…', buttons: ['cancel'] };
  if (obstacle) return { text: obstacle, buttons: ['dismiss'] };
  if (updatedTo) return { text: `已更新成 ${updatedTo}`, buttons: [] };
  if (files !== 'ready' || isHidden || !hasNewVersion(state, running)) return null;
  // It may be ready from an earlier visit, when nobody can say what it is called.
  const name = latest !== 'unknown' && commit ? ` ${commit}` : '';
  return { text: `有新版本${name}`, buttons: ['update', 'hide'] };
}
