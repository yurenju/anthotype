// A logout takes along what this device has kept, because someone else may use
// it next. What is not in the cloud yet stays, and someone is told before that.
import { ok, type Result } from '../../../shared/result.ts';
import type { KeptOriginals, Leaving } from '../device/kept.ts';
import type { SyncStatus } from '../sync/status.ts';

export interface LogOutSurroundings {
  kept: Pick<KeptOriginals, 'tryPlanLeaving' | 'forget'>;
  /** Why the sync has not sent something. */
  problems: () => SyncStatus['problems'];
  tryLogOut: () => Promise<Result<null>>;
  /** The list of the library and its thumbnails. */
  clear: () => Promise<void>;
}

/** What stays on this device. */
export interface Staying extends Omit<Leaving, 'ids'> {
  /** Photos of an import that are not in the cloud. */
  unsent: number;
  /** Photos with marks that are not in the cloud, or that were deleted or given back here. */
  unsentMarks: number;
  /** Nobody can say what is in the cloud, so everything stays. */
  isUnsure: boolean;
}

/**
 * Resolves to null after the logout, and otherwise to what would stay. The
 * second time, with `isTold`, it goes on anyway.
 */
export async function tryLeave(
  { kept, problems, tryLogOut, clear }: LogOutSurroundings,
  waiting: Pick<Staying, 'unsent' | 'unsentMarks'>,
  isTold: boolean,
): Promise<Result<Staying | null>> {
  const planned = await kept.tryPlanLeaving(problems());
  // The logout needs the cloud as well.
  if (!planned.ok && planned.error.code === 'OFFLINE') return planned;
  if (!planned.ok) console.warn(planned.error);
  const nothing: Leaving = { ids: [], unsynced: 0, apart: 0, notStored: 0 };
  const { ids, ...left } = planned.ok ? planned.value : nothing;
  const staying = { ...left, ...waiting, isUnsure: !planned.ok };
  const { unsent, unsentMarks, isUnsure } = staying;
  const isAnything =
    left.unsynced + left.apart + left.notStored + unsent + unsentMarks > 0 || isUnsure;
  if (isAnything && !isTold) return ok(staying);
  // First, because the page may be closed right after the logout.
  await kept.forget(ids);
  const done = await tryLogOut();
  if (!done.ok) return done;
  await clear();
  return ok(null);
}
