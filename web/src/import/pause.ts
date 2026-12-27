// Whether someone has paused the uploads, for all tabs and also after a reload.

export const PAUSED = 'uploads-paused';

export const isPaused = (storage: Pick<Storage, 'getItem'>): boolean =>
  storage.getItem(PAUSED) !== null;

export function setPaused(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  isPausedNow: boolean,
): void {
  if (isPausedNow) storage.setItem(PAUSED, '1');
  else storage.removeItem(PAUSED);
}
