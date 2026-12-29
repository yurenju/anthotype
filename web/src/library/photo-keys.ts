// What a key does while a photo is open.
import type { Panel } from './address.ts';

export type KeyAction = 'close' | 'previous' | 'next' | 'delete' | 'mark';

interface Now {
  /** Someone holds the key down. */
  repeat: boolean;
  /** Into a field, to which the keys belong. */
  isTyping: boolean;
  isInTrash: boolean;
  panel: Panel | null;
}

/** A Mac has no other key for it on its small keyboards. */
export const deletes = ({ key }: Pick<KeyboardEvent, 'key'>): boolean =>
  key === 'Delete' || key === 'Backspace';

/** `mark`: perhaps, if the key stands for a mark. */
export function actionForKey(key: string, now: Now): KeyAction | null {
  const { repeat, isTyping, isInTrash, panel } = now;
  // The sliders need the arrows, and Escape ends a crop.
  if (panel === 'edit') return null;
  if (key === 'Escape') return 'close';
  if (isTyping) return null;
  if (key === 'ArrowLeft') return 'previous';
  if (key === 'ArrowRight') return 'next';
  // Next to the list of the albums, someone may take a key for a letter to
  // look for, or `Delete` for taking the photo out.
  if (repeat || isInTrash || panel === 'albums') return null;
  return deletes({ key }) ? 'delete' : 'mark';
}
