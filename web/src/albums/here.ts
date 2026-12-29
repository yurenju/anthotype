// Putting photos into albums on this page.
import { marking } from '../library/marks.ts';
import { selection } from '../library/selecting.ts';
import { Store } from '../store.ts';
import { Arranging } from './arranging.ts';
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
  newId: () => crypto.randomUUID(),
});

/** The photos for which someone is asked for the name of a new album. */
export const newAlbum = new Store<{ ids: readonly string[] | null }>({ ids: null });
export function createAlbum(name: string, ids: readonly string[]): void {
  selection.stop();
  arranging.create(name, ids);
}

/** They stay selected, for someone who changes their mind. */
export const askForAlbum = (): void => {
  const { ids } = selection;
  if (ids.length > 0) newAlbum.set({ ids });
};

/** Everything that is done with the selected photos ends the selection. */
function withSelected(work: (ids: readonly string[]) => void): void {
  const { ids } = selection;
  if (ids.length === 0) return;
  // First, or the photos would be drawn once more before some of them leave.
  selection.stop();
  work(ids);
}
export const putSelected = (album: string): void =>
  withSelected((ids) => arranging.put(album, ids));
export const takeOutSelected = (album: string): void =>
  withSelected((ids) => arranging.takeOut(album, ids));
