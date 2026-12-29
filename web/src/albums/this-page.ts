// The albums of this page, and what someone has done about them here. Both are
// there from the start, because the first screen shows them. No decisions here.
import { tryReadAlbums, trySaveAlbums } from '../library/cache.ts';
import { library } from '../library/library.ts';
import { isListKept } from '../library/list-kept.ts';
import type { Holding } from '../offline/holding.ts';
import { createPageOutbox } from '../outbox/page-outbox.ts';
import { clock } from '../page.ts';
import { useStore } from '../store.ts';
import { Albums } from './albums.ts';
import { ALBUM_OUTBOX, type AlbumValues } from './own.ts';

/** There is one for the page. */
export const albums = new Albums({
  ...{ tryRead: tryReadAlbums, trySave: trySaveAlbums, isKept: isListKept, now: () => clock.now() },
});
library.goWith(albums);
export const useAlbums = <S>(select: (state: Albums['state']) => S): S =>
  useStore(albums.store, select);

/** There is one for the page. */
export const albumOutbox = createPageOutbox<AlbumValues>('anthotype-album-outbox', {
  ...ALBUM_OUTBOX,
  library: albums,
  onTooLate: () => {},
});

export const describeAlbumsHolding = (): Holding | null =>
  albumOutbox.isHeld ? { text: '正在存好相簿', isStuck: false } : null;
