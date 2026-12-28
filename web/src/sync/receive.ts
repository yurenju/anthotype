// Puts the steps of the cloud into the record of a photo that nobody has open.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Author } from '../author.ts';
import type { DeviceSurroundings } from '../device/photos.ts';
import type { DevicePhoto } from '../device/records.ts';
import { readHistory } from '../history.ts';
import { type CloudEdits, reconcile } from './reconcile.ts';
import type { SyncState } from './state.ts';

/**
 * `open`: the steps have to change, but someone has the photo open. `late`:
 * this device has written since `before`, so ask the cloud again.
 */
export type Received = 'done' | 'open' | 'late';

/** What a device knew before it has asked the cloud. */
export const versionOf = (sync: SyncState | null | undefined): string =>
  `${sync?.write} ${sync?.sending?.write}`;

export async function tryReceive(
  { records, tryHold }: Pick<DeviceSurroundings, 'records' | 'tryHold'>,
  id: string,
  cloud: CloudEdits,
  before: string,
  me: Author,
): Promise<Result<Received>> {
  const tryWrite = (isHeld: boolean) =>
    records.tryChange<Received | 'newer'>(id, 'all', (stored) => {
      const { photo } = stored;
      if (!photo) return { result: 'done' };
      const { editedAt, sync: known = null } = photo;
      if (versionOf(known) !== before) return { result: 'late' };
      const history = readHistory(stored.history, { by: me, at: editedAt });
      if (!history) return { result: 'newer' };
      const next = reconcile({ history, editedAt, sync: known }, cloud, me);
      if (next.history && !isHeld) return { result: 'open' };
      const { sync } = next;
      const current = (next.history ?? history).current;
      const changed: DevicePhoto = { ...photo, current, editedAt: next.editedAt, sync };
      return {
        result: 'done',
        change: { photo: changed, ...(next.history && { history: next.history }) },
      };
    });
  let written = await tryWrite(false);
  if (written.ok && written.value === 'open') {
    const hold = await tryHold(id, () => {});
    if (!hold) return ok('open');
    written = await tryWrite(true);
    await hold.release();
  }
  if (!written.ok) return written;
  if (written.value !== 'newer') return ok(written.value);
  const message = 'this device has steps of a newer version';
  return failed(new AppError({ code: 'EDITS_TOO_NEW', stage: 'sync', message }));
}
