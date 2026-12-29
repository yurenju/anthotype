// What someone does with albums on this page.
import { announce } from '../import/status.ts';
import { address, leaveAlbum, openAlbum } from '../library/address.ts';
import { marking } from '../library/marks.ts';
import { selection } from '../library/selecting.ts';
import { leaveOpenPhoto } from '../library/trash.ts';
import { Store } from '../store.ts';
import { Arranging } from './arranging.ts';
import { shorten } from './names.ts';
import { closeAlbumPanel, ofOpenPhoto } from './open-photo.ts';
import { albumOutbox, albums } from './this-page.ts';

const RECENT = 'library-albums';

export const recentAlbums = {
  // Storage may be forbidden. Then the albums are in their usual order.
  get: (): string[] => {
    try {
      const ids: unknown = JSON.parse(localStorage.getItem(RECENT) ?? '[]');
      return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  },
  set: (ids: string[]): void => {
    try {
      if (ids.length > 0) localStorage.setItem(RECENT, JSON.stringify(ids));
      else localStorage.removeItem(RECENT);
    } catch (error) {
      console.warn(error);
    }
  },
};

/** There is one for the page. */
const arranging = new Arranging({
  albumOf: (id) => albums.state.albums.get(id),
  ...{ outbox: albumOutbox, did: marking.did, recent: recentAlbums },
  leave: (id) => {
    if (address.get().album === id) leaveAlbum();
  },
  newId: () => crypto.randomUUID(),
});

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
export const ask = (asked: AlbumQuestion, from: HTMLElement | null = null): void =>
  albumQuestion.set({ asked, from });
/** Without forgetting `from`, which is needed right after it. */
export const askNothing = (): void => albumQuestion.set({ asked: null });

export function createAlbum(name: string, ids: readonly string[]): void {
  selection.stop();
  closeAlbumPanel();
  const id = arranging.create(name, ids);
  // Photos are what comes next.
  if (ids.length === 0) openAlbum(id);
}
export const renameAlbum = (id: string, name: string): void => arranging.rename(id, name);
export const removeAlbum = (id: string): void => arranging.remove(id);

/** They stay selected or open, for someone who changes their mind. */
export const askForAlbum = (ids: readonly string[], from: HTMLElement | null): void => {
  if (ids.length > 0) ask({ about: 'new', ids }, from);
};

/** What the list of the albums does with the photos that it is about. */
export interface AlbumActions {
  put: (album: string) => void;
  takeOut: (album: string) => void;
  setCover: (album: string) => void;
}
export const withOpenPhoto: AlbumActions = ofOpenPhoto({
  ...{ put: arranging.put, takeOut: arranging.takeOut, leaveOpenPhoto },
  setCover: (album, photo) => arranging.setCover(album, photo),
});

/** Everything that is done with the selected photos ends the selection. */
function withSelected(work: (ids: readonly string[]) => void): void {
  const { ids } = selection;
  if (ids.length === 0) return;
  // First, or the photos would be drawn once more before some of them leave.
  selection.stop();
  work(ids);
}
export const withSelection: AlbumActions = {
  put: (album) => withSelected((ids) => void arranging.put(album, ids)),
  takeOut: (album) => withSelected((ids) => arranging.takeOut(album, ids)),
  setCover: (album) => withSelected(([id = '']) => arranging.setCover(album, id)),
};
/** Into the album for which someone has chosen them. Ends that, and goes back to it. */
export const putChosen = (): void => {
  const album = albums.state.albums.get(address.get().addingTo ?? '');
  if (!album) return;
  withSelected((ids) => {
    if (!arranging.put(album.id, ids)) announce(`選到的照片已經在「${shorten(album.name)}」裡`);
  });
};
