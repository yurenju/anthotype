// The outbox of this page. It is there from the start, because its values lie
// over the first list that is shown. Sending them comes later, see send.ts.
import { queue } from '../import/queue.ts';
import { announce } from '../import/status.ts';
import { library } from '../library/library.ts';
import type { Holding } from '../offline/holding.ts';
import { clock, createHold } from '../page.ts';
import { Outbox, type OutboxMessage } from './outbox.ts';
import { outboxStore } from './records.ts';
import { addTooLate } from './too-late.ts';

const channel = new BroadcastChannel('anthotype-outbox');

/** There is one for the page. */
export const outbox = new Outbox({
  ...{ store: outboxStore, library, queue, clock },
  channel: {
    post: (message) => channel.postMessage(message),
    listen: (work) =>
      channel.addEventListener('message', ({ data }) => work(data as OutboxMessage)),
  },
  holdPage: createHold(),
  onStorageFailed: () => announce('這台裝置存不了剛才做的事，先不要關掉這個頁面'),
  onTooLate: addTooLate,
  newWrite: () => crypto.randomUUID(),
});

export const describeOutboxHolding = (): Holding | null =>
  outbox.isHeld ? { text: '正在存好標記和刪除', isStuck: false } : null;
