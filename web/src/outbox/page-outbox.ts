// What every outbox of this page has in common. No decisions here.
import { queue } from '../import/queue.ts';
import { announce } from '../import/status.ts';
import { library } from '../library/library.ts';
import { clock, createHold } from '../page.ts';
import { Outbox, type OutboxMessage, type OutboxSurroundings } from './outbox.ts';
import { createOutboxStore } from './records.ts';

type Shared = 'store' | 'queue' | 'clock' | 'isListed' | 'channel' | 'holdPage';
type Own<F> = Omit<OutboxSurroundings<F>, Shared | 'onStorageFailed' | 'newWrite'>;

/** `name` is the one of its database, and of the channel to the other tabs. */
export function createPageOutbox<F extends object>(name: string, own: Own<F>): Outbox<F> {
  const channel = new BroadcastChannel(name);
  return new Outbox<F>({
    ...{ ...own, store: createOutboxStore<F>(name), queue, clock },
    isListed: (id) => (library.state.list?.indexOf(id) ?? -1) >= 0,
    channel: {
      post: (message) => channel.postMessage(message),
      listen: (work) =>
        channel.addEventListener('message', ({ data }) => work(data as OutboxMessage)),
    },
    holdPage: createHold(),
    onStorageFailed: () => announce('這台裝置存不了剛才做的事，先不要關掉這個頁面'),
    newWrite: () => crypto.randomUUID(),
  });
}
