// What someone is asked before photos are deleted for good.
import type { ErrorCode } from '../../../shared/errors.ts';
import { Store } from '../store.ts';
import { describeAmount } from './dates.ts';
import { describeBytes } from './details.ts';
import type { PhotoList } from './photo-list.ts';

/** The photos that someone has seen. What comes into the trash after that is not meant. */
export const eraseQuestion = new Store<{ ids: readonly string[] | null }>({ ids: null });
export const askToErase = (ids: readonly string[]): void => {
  if (ids.length > 0) eraseQuestion.set({ ids });
};

interface Trash {
  trash: PhotoList;
  trashBytes: ReadonlyMap<string, number>;
}

export function describeErasing(ids: readonly string[], { trash, trashBytes }: Trash) {
  const sizes = ids.flatMap((id) => trashBytes.get(id) ?? []);
  const bytes = sizes.reduce((sum, size) => sum + size, 0);
  const waiting = trash
    .indexesOf(ids)
    .filter((index) => index >= 0 && !trash.at(index).backedUp).length;
  // The cloud says how large they are, and it may not have heard of some of them yet.
  const amount = sizes.length < ids.length ? '至少' : '約';
  return {
    title: `永久刪除 ${describeAmount(ids.length)}照片？`,
    text: [
      '原檔和修圖步驟都會從雲端刪掉，之後救不回來。',
      bytes > 0 && `可以空出${amount} ${describeBytes(bytes)}。`,
      waiting > 0 && `有 ${describeAmount(waiting)}還沒備份完，也不會再上傳。`,
    ]
      .filter(Boolean)
      .join(''),
  };
}

export const describeErased = (erased: number, refused: number): string =>
  [
    erased > 0 && `已永久刪除 ${describeAmount(erased)}`,
    refused > 0 && `有 ${describeAmount(refused)}不在雲端的垃圾桶，沒有刪除`,
  ]
    .filter(Boolean)
    .join('，');

/** Null when it is possible. */
export function whyNotErase(isOnline: boolean, problem: ErrorCode | undefined): string | null {
  return isOnline && problem !== 'OFFLINE' ? null : '沒有網路，不能永久刪除';
}
