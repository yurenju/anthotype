// What becomes of the steps on this device when the ones of the cloud arrive.
import { FIRST_STEP, mergeEdits } from '../../../shared/edits.ts';
import type { Author } from '../author.ts';
import type { History } from '../history.ts';
import { NOTHING_KNOWN, type SyncState } from './state.ts';

/** All steps of a photo in the cloud. */
export interface CloudEdits {
  library: string;
  /** 0 and null when nobody has edited it. */
  revision: number;
  write: string | null;
  /** Also null when this device knows the write already. */
  history: History | null;
  editedAt: number;
  /** The id of the step that the library shows. */
  pictured: string | null;
}
export interface LocalEdits {
  history: History;
  editedAt: number;
  sync: SyncState | null;
}

export interface Reconciled {
  /** Null when the steps of this device stay as they are. */
  history: History | null;
  editedAt: number;
  sync: SyncState;
}

const idsOf = ({ steps }: History) => steps.map(({ id }) => id);
const isSame = (one: readonly string[], other: readonly string[]) =>
  one.length === other.length && one.every((id, i) => id === other[i]);

export function reconcile(local: LocalEdits, cloud: CloudEdits, me: Author): Reconciled {
  const { history, editedAt, sync: known } = local;
  const { library, write, revision, pictured, history: theirs } = cloud;
  const apart = known?.apart ?? null;
  const know = (last: typeof NOTHING_KNOWN | NonNullable<SyncState['sending']>): Reconciled => {
    const { ids, current, editedAt: at } = last;
    const sync = { ...{ library, write, revision, ids, current, pictured }, sending: null, apart };
    return { history: null, editedAt, sync: { ...sync, editedAt: at } };
  };
  if (known?.write && write === known.write) return know(known);
  // The answer got lost, but the steps did not.
  if (known?.sending && write === known.sending.write) return know(known.sending);
  // Nobody has edited it, or someone has put back an older copy of the
  // database. Then everything has to be sent once more.
  if (!theirs) return { history: null, editedAt, sync: { ...NOTHING_KNOWN, library, apart } };

  const [mine, ids] = [idsOf(history), idsOf(theirs)];
  const { current } = theirs;
  const sync = { library, write, revision, ids, current, pictured, sending: null, apart };
  if (isSame(mine, ids) && history.current === current) {
    return { history: null, editedAt, sync: { ...sync, editedAt } };
  }

  const before = known?.write ? known : { ids: [FIRST_STEP], current: 0 };
  const take = (): Reconciled => {
    // Later than before, or the thumbnail would not follow.
    const at = Math.max(cloud.editedAt, editedAt + 1);
    return { history: theirs, editedAt: at, sync: { ...sync, editedAt: at } };
  };
  // After an older copy of the database was put back, it may lack steps that
  // nobody has taken away.
  const isNext = !known?.write || library === known.library;
  const isUnchanged = isSame(mine, before.ids) && history.current === before.current;
  if (isUnchanged && isNext) return take();

  const merged = mergeEdits({ ...history, editedAt }, { ...theirs, editedAt: cloud.editedAt });
  if (merged.steps.length === ids.length && merged.current === current) return take();
  const isNew = (other: readonly string[]) => (id: string) =>
    !other.includes(id) && !before.ids.includes(id);
  const added = theirs.steps.filter(({ id }) => isNew(mine)(id)).at(-1)?.by;
  const isApart = added && added.device !== me.device && mine.some(isNew(ids));
  return {
    history: { steps: [...merged.steps], current: merged.current },
    editedAt: Math.max(editedAt, cloud.editedAt) + 1,
    sync: { ...sync, editedAt: cloud.editedAt, apart: isApart ? added : apart },
  };
}
