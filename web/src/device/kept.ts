// The originals that stay on this device after someone has edited a photo of
// the library, so that the next time does not have to download them again.
//
// Only what is certainly in the cloud is removed here:
//
// - The cloud is asked for the originals first. Without an answer, all stay.
// - Photos that are open in any tab stay, because this needs their lock.
// - Whether the steps are synced is looked at once more at the moment of the
//   change, because another tab may have added one.
//
// To make room, only the original goes, and its record with the steps stays.
// After a logout, nothing of these photos may stay. The same goes for a photo that
// someone has deleted for good, unless some of its steps are only here.
import { type EditsBatch, editsPath } from '../../../shared/edits.ts';
import {
  type CheckedFiles,
  type CheckFiles,
  type FileState,
  MAX_FILES_PER_CHECK,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { json, type trySend } from '../cloud/api.ts';
import type { Pictures } from '../sync/pictures.ts';
import { isSynced } from '../sync/state.ts';
import type { SyncStatus } from '../sync/status.ts';
import type { DeviceSurroundings } from './photos.ts';
import { type DevicePhoto, isUnderstood, type Records, tryListFiles } from './records.ts';

export interface KeptSurroundings extends Pick<DeviceSurroundings, 'tryHold' | 'takeOver'> {
  records: Pick<Records, 'tryChange' | 'tryListPhotos'>;
  originals: Pick<DeviceSurroundings['originals'], 'remove' | 'removeLeftovers'>;
  pictures: Pick<Pictures, 'tryListIds' | 'tryRead' | 'tryRemove'>;
  /** Without asking for the login, and never without an end. */
  send: typeof trySend;
  /** The id of the library that the cloud has now. Null when it does not say. */
  askForLibrary: () => Promise<string | null>;
}

export interface Cleared {
  photos: number;
  bytes: number;
  /** Originals that are still here. */
  left: number;
}

/** What a logout can remove, and what has to stay. */
export interface Leaving {
  /** Everything about them is in the cloud. */
  ids: string[];
  /** Photos whose last steps are only here. */
  unsynced: number;
  /** Those that the cloud never takes, because it has steps of another file of the photo. */
  apart: number;
  /** Edited photos whose original is only here, or on its way. */
  notStored: number;
}

/** Whether the cloud has said that it has all steps of the photo. */
const hasSyncedSteps = (photo: DevicePhoto): boolean =>
  isSynced(photo) && !photo.sync?.sending && isUnderstood(photo);

/** The one that nobody has opened for the longest time first. */
const byLastVisit = (a: DevicePhoto, b: DevicePhoto): number =>
  (a.openedAt ?? a.editedAt) - (b.openedAt ?? b.editedAt);

export class KeptOriginals {
  readonly #around: KeptSurroundings;

  constructor(around: KeptSurroundings) {
    this.#around = around;
  }

  /** Until this many bytes are free, or as many as possible. */
  async tryClear(wanted = Infinity): Promise<Result<Cleared>> {
    const found = await this.#tryFind();
    if (!found.ok) return found;
    const { clearable, all } = found.value;
    const cleared: Cleared = { photos: 0, bytes: 0, left: all };
    for (const { id, size } of clearable) {
      if (cleared.bytes >= wanted) break;
      if (!(await this.#clear(id))) continue;
      cleared.photos++;
      cleared.bytes += size;
      cleared.left--;
    }
    return ok(cleared);
  }

  /** How many bytes `makeRoom` could free, as far as anyone knows. */
  measure = async (): Promise<number> => {
    const found = await this.#tryFind();
    return found.ok ? found.value.clearable.reduce((sum, { size }) => sum + size, 0) : 0;
  };

  async #tryFind(): Promise<Result<{ clearable: DevicePhoto[]; all: number }>> {
    const listed = await this.#around.records.tryListPhotos();
    if (!listed.ok) return listed;
    const kept = listed.value.filter(({ file }) => file);
    const candidates = kept.filter(hasSyncedSteps).toSorted(byLastVisit);
    const states = await this.#tryAsk(candidates);
    if (!states.ok) return states;
    const clearable = candidates.filter(({ id }) => states.value.get(id) === 'stored');
    return ok({ clearable, all: kept.length });
  }

  /** For someone who needs the space now. Resolves to how many bytes became free. */
  makeRoom = async (bytes: number): Promise<number> => {
    const cleared = await this.tryClear(bytes);
    if (cleared.ok) return cleared.value.bytes;
    console.warn(cleared.error);
    return 0;
  };

  /** What a logout would do. `problems`: why the sync has not sent something. */
  async tryPlanLeaving(problems: SyncStatus['problems']): Promise<Result<Leaving>> {
    const listed = await this.#around.records.tryListPhotos();
    if (!listed.ok) return listed;
    const states = await this.#tryAsk(listed.value);
    if (!states.ok) return states;
    // An older copy of the database may have come back, without the last steps.
    const stored = listed.value.filter(({ id }) => states.value.get(id) === 'stored');
    const library = await this.#tryAskForLibrary(stored);
    if (!library.ok) return library;
    const isElsewhere = ({ sync }: DevicePhoto) =>
      Boolean(sync?.write) && sync?.library !== library.value;
    const leaving: Leaving = { ids: [], unsynced: 0, apart: 0, notStored: 0 };
    for (const photo of listed.value) {
      if (states.value.get(photo.id) !== 'stored') leaving.notStored++;
      else if (!hasSyncedSteps(photo) && problems.get(photo.id) === 'EDITS_OF_OTHER_FILE')
        leaving.apart++;
      else if (!hasSyncedSteps(photo) || isElsewhere(photo) || (await this.#hasNewPicture(photo)))
        leaving.unsynced++;
      else leaving.ids.push(photo.id);
    }
    return ok(leaving);
  }

  /** Removes everything about these photos, also when another tab has one open. */
  async forget(ids: readonly string[]): Promise<void> {
    const { takeOver } = this.#around;
    for (const id of ids) {
      const hold = await takeOver(id, () => {});
      await this.#forgetOne(id);
      await hold?.release();
    }
    await this.#removeLeftovers();
  }

  /** Someone has to hold it. */
  async #forgetOne(id: string): Promise<void> {
    const { records, originals, pictures } = this.#around;
    // Its last step may have come in just now.
    const forgotten = await records.tryChange<string | null>(id, 'photo', ({ photo }) =>
      photo && hasSyncedSteps(photo)
        ? { result: photo.file, change: { remove: true } }
        : { result: null },
    );
    if (!forgotten.ok) console.warn(forgotten.error);
    else if (forgotten.value !== null) {
      if (forgotten.value) await originals.remove(forgotten.value);
      const removed = await pictures.tryRemove(id);
      if (!removed.ok) console.warn(removed.error);
    }
  }

  /**
   * Removes what is left of photos that someone has deleted for good, also on
   * another device. Only when the cloud says so: it may not know an original
   * for another reason, such as an older copy of the database, and then this
   * may be the last one. One that is open stays until the next time.
   */
  async forgetErased(): Promise<void> {
    const listed = await this.#around.records.tryListPhotos();
    if (!listed.ok) return console.warn(listed.error);
    const asked = await this.#tryCheck(listed.value.filter(hasSyncedSteps));
    if (!asked.ok) return;
    const gone = listed.value.filter(({ id }) => asked.value.erased.has(id));
    if (gone.length === 0) return;
    // Its steps may only be in another one, whatever this one says about the original.
    const library = await this.#around.askForLibrary();
    for (const { id } of gone.filter(({ sync }) => !sync?.library || sync.library === library)) {
      const hold = await this.#around.tryHold(id, () => {});
      if (!hold) continue;
      await this.#forgetOne(id);
      await hold.release();
    }
  }

  /** What an earlier logout has left behind, when the page was closed in the middle of it. */
  async #removeLeftovers(): Promise<void> {
    const { records, originals, pictures } = this.#around;
    await originals.removeLeftovers(() => tryListFiles(records));
    const drawn = await pictures.tryListIds();
    const listed = await records.tryListPhotos();
    if (!drawn.ok || !listed.ok) return;
    const known = new Set(listed.value.map(({ id }) => id));
    for (const id of drawn.value.filter((id) => !known.has(id))) {
      const removed = await pictures.tryRemove(id);
      if (!removed.ok) console.warn(removed.error);
    }
  }

  /** The id of the library that the cloud has now. Null when it does not say it for any photo. */
  async #tryAskForLibrary(photos: readonly DevicePhoto[]): Promise<Result<string | null>> {
    for (const { id, sync } of photos) {
      if (!sync?.write) continue;
      // Without the steps, because this device has them.
      const path = `${editsPath(id)}?from=0&known=${sync.write}`;
      const batch = await this.#around.send<EditsBatch>(path);
      if (batch.ok) return ok(batch.value.library);
      const { code } = batch.error;
      // Only about this photo, and the next one can say it as well.
      if (code !== 'FILE_UNKNOWN' && code !== 'EDITS_OF_OTHER_FILE') return batch;
    }
    return ok(null);
  }

  /** What the cloud has of these originals. */
  async #tryAsk(photos: readonly DevicePhoto[]): Promise<Result<Map<string, FileState>>> {
    const checked = await this.#tryCheck(photos);
    return checked.ok ? ok(checked.value.states) : checked;
  }

  /** `erased`: their photos were deleted for good. */
  async #tryCheck(photos: readonly DevicePhoto[]) {
    const states = new Map<string, FileState>();
    const erased = new Set<string>();
    for (let start = 0; start < photos.length; start += MAX_FILES_PER_CHECK) {
      const files = photos
        .slice(start, start + MAX_FILES_PER_CHECK)
        .map(({ id }) => ({ hash: id }));
      const request: CheckFiles = { files };
      const checked = await this.#around.send<
        // An older Worker does not say what was erased.
        Pick<CheckedFiles, 'files'> & Partial<Pick<CheckedFiles, 'erased'>>
      >('/api/files/check', json(request));
      if (!checked.ok) return checked;
      for (const [i, { hash }] of files.entries())
        states.set(hash, checked.value.files[i] ?? 'new');
      for (const hash of checked.value.erased ?? []) erased.add(hash);
    }
    return ok({ states, erased });
  }

  /** Removes the original of a photo. False when it has to stay. */
  async #clear(id: string): Promise<boolean> {
    const { records, originals, tryHold } = this.#around;
    const hold = await tryHold(id, () => {});
    if (!hold) return false;
    // The record first: a file without one is found the next time.
    const tryForget = (isWritten: boolean) =>
      records.tryChange<string | null>(id, 'photo', ({ photo }) => {
        if (!photo?.file || !hasSyncedSteps(photo)) return { result: null };
        const change = { photo: { ...photo, file: '' } };
        return { result: photo.file, ...(isWritten && { change }) };
      });
    try {
      let file = await tryForget(true);
      const isFull = !file.ok && file.error.code === 'DEVICE_FULL';
      // Without any room, not even the record can change before the file is gone.
      if (isFull) file = await tryForget(false);
      if (!file.ok) console.warn(file.error);
      if (!file.ok || !file.value) return false;
      await originals.remove(file.value);
      // If this fails too, the photo is downloaded again as if the browser had removed the file.
      const forgotten = isFull ? await tryForget(true) : file;
      if (!forgotten.ok) console.warn(forgotten.error);
      return true;
    } finally {
      await hold.release();
    }
  }

  /** Whether the library in the cloud still waits for how the photo looks now. */
  async #hasNewPicture({ id, sync }: DevicePhoto): Promise<boolean> {
    if (!sync?.write) return false;
    const step = sync.ids[sync.current];
    if (sync.pictured === step) return false;
    const picture = await this.#around.pictures.tryRead(id);
    return picture.ok && picture.value?.step === step;
  }
}
