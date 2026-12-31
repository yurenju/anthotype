// A logout takes along what this device has kept, because someone else may use
// it next. What is not in the cloud yet stays, and someone is told before that.
import { ok, type Result } from '../../../shared/result.ts';
import type { KeptOriginals, Leaving } from '../device/kept.ts';

export interface LogOutSurroundings {
  kept: Pick<KeptOriginals, 'tryPlanLeaving' | 'forget'>;
  /** Resolves when nothing more is going to be written that `kept` should know. */
  stop: () => Promise<void>;
  /** What is left of an import from Lightroom, with the folders that may be read. */
  tryForgetLightroom: () => Promise<Result<null>>;
  tryLogOut: () => Promise<Result<null>>;
  /** The list of the library and its thumbnails. */
  clear: () => Promise<void>;
}

/** What stays on this device. */
export interface Staying extends Omit<Leaving, 'ids'> {
  /** Photos of an import that are not in the cloud. */
  unsent: number;
  /** Photos that have not come over from Lightroom. Their files are safe where they are. */
  unmoved: number;
  /** Photos with marks that are not in the cloud, or that were deleted or given back here. */
  unsentMarks: number;
  /** Albums that were made or changed here, and photos that were put into some or taken out. */
  unsentAlbums: number;
  /** Nobody can say what is in the cloud, so everything stays. */
  isUnsure: boolean;
}

/**
 * Resolves to null after the logout, and otherwise to what would stay. The
 * second time, with `isTold`, it goes on anyway.
 */
export async function tryLeave(
  { kept, stop, tryForgetLightroom, tryLogOut, clear }: LogOutSurroundings,
  waiting: Pick<Staying, 'unsent' | 'unmoved' | 'unsentMarks' | 'unsentAlbums'>,
  isTold: boolean,
): Promise<Result<Staying | null>> {
  await stop();
  const planned = await kept.tryPlanLeaving();
  // The logout needs the cloud as well.
  if (!planned.ok && planned.error.code === 'OFFLINE') return planned;
  if (!planned.ok) console.warn(planned.error);
  const nothing: Leaving = { ids: [], unsynced: 0, notStored: 0 };
  const { ids, ...left } = planned.ok ? planned.value : nothing;
  const staying = { ...left, ...waiting, isUnsure: !planned.ok };
  const waits = waiting.unsent + waiting.unmoved + waiting.unsentMarks + waiting.unsentAlbums;
  const isAnything = left.unsynced + left.notStored + waits > 0 || staying.isUnsure;
  if (isAnything && !isTold) return ok(staying);
  // First, because whoever comes next must not get it. When it does not work,
  // someone is still logged in and can try again.
  const forgotten = await tryForgetLightroom();
  if (!forgotten.ok) return forgotten;
  // Before the logout, because the page may be closed right after it.
  await kept.forget(ids);
  const done = await tryLogOut();
  if (!done.ok) return done;
  await clear();
  return ok(null);
}
