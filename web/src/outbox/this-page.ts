import type { PhotoFields } from '../../../shared/library.ts';
// The outbox of this page. It is there from the start, because its values lie
// over the first list that is shown. Sending them comes later, see send.ts.
import { library } from '../library/library.ts';
import type { Holding } from '../offline/holding.ts';
import { createPageOutbox } from './page-outbox.ts';
import { addTooLate } from './too-late.ts';

/** There is one for the page. */
export const outbox = createPageOutbox<PhotoFields>('anthotype-outbox', {
  library,
  isReturn: ({ trashed }) => trashed === false,
  onTooLate: addTooLate,
});

export const describeOutboxHolding = (): Holding | null =>
  outbox.isHeld ? { text: '正在存好標記和刪除', isStuck: false } : null;
