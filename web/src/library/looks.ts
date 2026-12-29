// Which file of a photo the library shows, for this page. No decisions here,
// see file-looks.ts.
import { useStore } from '../store.ts';
import { openPictures } from '../sync/pictures.ts';
import type { EditedPicture } from '../sync/pictures.ts';
import { FileLooks } from './file-looks.ts';
import { known } from './known.ts';
import { library } from './library.ts';
import { previews } from './previews.ts';

/** There is one for the page. */
export const looks = new FileLooks({
  pictures: openPictures(),
  find: async (id) => {
    const opened = previews.store.get().opened.get(id);
    const photo = opened?.photo ?? (await known.find(id));
    const files = [...(opened?.files ?? []), ...(photo?.files ?? [])];
    return { hashes: [...new Set(files.map(({ hash }) => hash))], photo };
  },
  library,
});
known.onAnswer((photo) => void looks.hear(photo));
const NONE: ReadonlyMap<string, EditedPicture> = new Map();
/** What this device has made of the files of an open photo, by their hash. */
export const useOwnLooks = (id: string): ReadonlyMap<string, EditedPicture> =>
  useStore(looks.store, ({ photo, own }) => (photo === id ? own : NONE));
