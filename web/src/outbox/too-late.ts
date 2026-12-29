// Photos that someone wanted back after the cloud had begun to erase them.
import { describeAmount } from '../library/dates.ts';
import { Store } from '../store.ts';

/** Until someone has read it, because it may arrive while nobody looks. */
export const tooLate = new Store<{ photos: number }>({ photos: 0 });
export const addTooLate = (photos: number): void =>
  tooLate.set({ photos: tooLate.get().photos + photos });
export const describeTooLate = (photos: number): string =>
  `${describeAmount(photos)}照片來不及救回，已經永久刪除`;
