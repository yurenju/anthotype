// What becomes of the steps on this device when the ones of the cloud arrive.
import { FIRST_STEP, mergeEdits } from '../../../shared/edits.ts';
import type { Author } from '../author.ts';
import type { History } from '../history.ts';
import { NOTHING_KNOWN, type SyncState } from './state.ts';

/** All steps of a photo in the cloud. */
export interface CloudEdits {
  /** 0 and null when nobody has edited it. */
  revision: number;
  write: string | null;
  history: History | null;
  editedAt: number;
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
  const { write, revision, history: theirs } = cloud;
  const apart = known?.apart ?? null;
  // Nobody has edited it, or someone has put back an older copy of the
  // database. Then everything has to be sent once more.
  if (!theirs) return { history: null, editedAt, sync: { ...NOTHING_KNOWN, apart } };

  const [mine, ids] = [idsOf(history), idsOf(theirs)];
  const { current } = theirs;
  const sync = { write, revision, ids, current, sending: null, apart };
  const stay = (editedAt: number): Reconciled => ({
    ...{ history: null, editedAt: local.editedAt },
    sync: { ...sync, editedAt },
  });
  if (known && write === known.write) return stay(known.editedAt);
  // The answer got lost, but the steps did not.
  if (known?.sending && write === known.sending.write) return stay(known.sending.editedAt);
  if (isSame(mine, ids) && history.current === current) return stay(editedAt);

  const before = known?.write ? known : { ids: [FIRST_STEP], current: 0 };
  const take = (): Reconciled => {
    // Later than before, or the thumbnail would not follow.
    const at = Math.max(cloud.editedAt, editedAt + 1);
    return { history: theirs, editedAt: at, sync: { ...sync, editedAt: at } };
  };
  // A lower number is from an older copy of the database, which may lack steps.
  const isNext = revision > (known?.revision ?? 0);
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
