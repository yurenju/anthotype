// The dialogs that ask something about an album. Only one at a time.
import { address } from '../library/address.ts';
import { Store } from '../store.ts';

/** What someone is asked before something is done. `new`: which photos go into it, if any. */
export type AlbumQuestion =
  | { about: 'new'; ids: readonly string[] }
  | { about: 'name'; album: string }
  | { about: 'removal'; album: string };
interface Asked {
  asked: AlbumQuestion | null;
  /** Where the keyboard goes on after it, when what was pressed is gone by then. */
  from: HTMLElement | null;
}
export const albumQuestion = new Store<Asked>({ asked: null, from: null });
/** Not which photo is open, because the server may give that one another id. */
const whereNow = (): string => {
  const { photo, panel, isSelecting, isInTrash, isInAlbums, album, addingTo } = address.get();
  return JSON.stringify([
    ...[photo !== null, panel, isSelecting],
    ...[isInTrash, isInAlbums, album, addingTo],
  ]);
};
let askedAt = '';
export const ask = (asked: AlbumQuestion, from: HTMLElement | null = null): void => {
  askedAt = whereNow();
  albumQuestion.set({ asked, from });
};
/** Without forgetting `from`, which is needed right after it. */
export const askNothing = (): void => albumQuestion.set({ asked: null });
// The back button leaves what the question was about, so nobody sees the answer.
address.subscribe(() => {
  if (albumQuestion.get().asked && whereNow() !== askedAt) askNothing();
});
