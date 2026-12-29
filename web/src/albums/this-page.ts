// The albums of this page, and what someone has done about them here. Both are
// there from the start, because the first screen shows them. No decisions here.
import { queue } from '../import/queue.ts';
import { announce } from '../import/status.ts';
import { tryReadAlbums, trySaveAlbums } from '../library/cache.ts';
import { library } from '../library/library.ts';
import { isListKept } from '../library/list-kept.ts';
import type { Holding } from '../offline/holding.ts';
import { Outbox, type OutboxMessage } from '../outbox/outbox.ts';
import { createOutboxStore } from '../outbox/records.ts';
import { clock, createHold } from '../page.ts';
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

const DATABASE = 'anthotype-album-outbox';
const channel = new BroadcastChannel(DATABASE);

/** There is one for the page. */
export const albumOutbox = new Outbox<AlbumValues>({
  ...{ ...ALBUM_OUTBOX, store: createOutboxStore(DATABASE), library: albums, queue, clock },
  isListed: (id) => (library.state.list?.indexOf(id) ?? -1) >= 0,
  channel: {
    post: (message) => channel.postMessage(message),
    listen: (work) =>
      channel.addEventListener('message', ({ data }) => work(data as OutboxMessage)),
  },
  holdPage: createHold(),
  onStorageFailed: () => announce('這台裝置存不了剛才做的事，先不要關掉這個頁面'),
  onTooLate: () => {},
  newWrite: () => crypto.randomUUID(),
});

export const describeAlbumsHolding = (): Holding | null =>
  albumOutbox.isHeld ? { text: '正在存好相簿', isStuck: false } : null;
