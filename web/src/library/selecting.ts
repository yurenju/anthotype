// Selecting photos on this page, and saying something about all of them.
import { outbox } from '../outbox/this-page.ts';
import { useStore } from '../store.ts';
import { address, startSelecting, stopSelecting } from './address.ts';
import { hasAll, type Marks, marksForKey, toggled } from './marking.ts';
import { marking } from './marks.ts';
import { Selection } from './selection.ts';
import { shown } from './showing.ts';

/** There is one for the page. */
export const selection = new Selection({
  ...{ shown: shown.store, address, startSelecting, stopSelecting, idOf: outbox.idOf },
});
export const useSelection = <S>(select: (state: Selection['state']) => S): S =>
  useStore(selection.store, select);

/** Everyone gets it, and then nothing is selected anymore. */
function mark(wanted: Marks): void {
  const { ids } = selection;
  // First, or the photos would be drawn once more before those that do not
  // match the filter leave.
  selection.stop();
  marking.mark(ids, wanted);
}
/** Into the trash, or out of it. */
export const moveSelected = (trashed: boolean): void => {
  if (selection.state.amount > 0) mark({ trashed });
};
/** Only when all of them have it already, it takes it away. */
export const pressMark = (pressed: Marks): void => {
  const { commonMarks: now } = selection;
  // Taking away stars is a choice of its own.
  mark(pressed.stars === 0 ? pressed : toggled(now, pressed));
};

/** Does nothing with other keys. */
export function markWithKey(key: string): void {
  const { commonMarks: now, state } = selection;
  const marks = state.amount > 0 ? marksForKey(key, now) : null;
  // `U` and `0` may have nothing to take away.
  if (marks && !hasAll(now, marks)) mark(marks);
}
