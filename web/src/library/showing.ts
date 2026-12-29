// The photos that this page shows.
import { albums } from '../albums/this-page.ts';
import { outbox } from '../outbox/this-page.ts';
import { useStore } from '../store.ts';
import { address } from './address.ts';
import { library } from './library.ts';
import { ShownPhotos } from './shown.ts';

// Not for the next visit: days later, a library with only some of its photos
// would be a surprise. But a phone may load the page again at any moment.
const FILTER = 'library-filter';

/** There is one for the page. */
export const shown = new ShownPhotos({
  library: library.store,
  albums: albums.store,
  address,
  storage: {
    // Storage may be forbidden. The filter works all the same, until a reload.
    get: () => {
      try {
        return sessionStorage.getItem(FILTER);
      } catch {
        return null;
      }
    },
    set: (text) => {
      try {
        sessionStorage.setItem(FILTER, text);
      } catch (error) {
        console.warn(error);
      }
    },
  },
  idOf: outbox.idOf,
});
export const useShown = <S>(select: (state: ShownPhotos['state']) => S): S =>
  useStore(shown.store, select);
