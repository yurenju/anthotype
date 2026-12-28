// Deletes photos of this device, so that the last time can be undone.
//
// The records go at once and are kept in memory. The originals stay until
// someone cannot want them back anymore. If the page is closed before that,
// they are files without a record, which `removeLeftovers` finds the next time.
import { ok, type Result } from '../../../shared/result.ts';
import type { DeviceSurroundings, Hold } from './photos.ts';
import type { DevicePhoto, StoredPhoto } from './records.ts';

interface Pending {
  photos: StoredPhoto[];
  /** From now on, files without a record can be removed. */
  stopGuarding: () => void;
}

export interface Deleted {
  photos: DevicePhoto[];
  /** Photos that another tab is editing. They are still there. */
  elsewhere: string[];
}

export class Deletion {
  readonly #around: Pick<DeviceSurroundings, 'records' | 'originals' | 'tryHold'>;
  #pending: Pending | null = null;

  constructor(around: Pick<DeviceSurroundings, 'records' | 'originals' | 'tryHold'>) {
    this.#around = around;
  }

  /**
   * All that no other tab has open, or none of them when that fails. Only when
   * something is really deleted, the last time cannot be undone anymore.
   */
  async tryDelete(ids: readonly string[]): Promise<Result<Deleted>> {
    const { records, tryHold } = this.#around;
    // Before the records are gone, or another tab could take the files for leftovers.
    const stopGuarding = await this.#guardFiles();
    let pending: Pending | null = null;
    const holds: Hold[] = [];
    try {
      const elsewhere: string[] = [];
      const free: string[] = [];
      for (const id of ids) {
        const hold = await tryHold(id, () => {});
        if (hold) holds.push(hold);
        (hold ? free : elsewhere).push(id);
      }
      if (free.length === 0) return ok({ photos: [], elsewhere });
      const taken = await records.tryTake(free);
      if (!taken.ok) return taken;
      if (taken.value.length > 0) pending = { photos: taken.value, stopGuarding };
      return ok({ photos: taken.value.map(({ photo }) => photo), elsewhere });
    } finally {
      for (const hold of holds) await hold.release();
      if (pending) {
        await this.finish();
        this.#pending = pending;
      } else stopGuarding();
    }
  }

  /** Brings back what was deleted last, and returns how many. When it fails, it can be tried again. */
  async tryUndo(): Promise<Result<number>> {
    const pending = this.#pending;
    if (!pending) return ok(0);
    const restored = await this.#around.records.tryPutBack(pending.photos);
    if (!restored.ok) return restored;
    // Someone has chosen the same file again in another tab, which counts.
    const back = new Set(restored.value);
    await this.#end(pending.photos.filter(({ photo }) => !back.has(photo.id)));
    return ok(back.size);
  }

  /** From now on, it cannot be undone, and the space is free. */
  async finish(): Promise<void> {
    if (this.#pending) await this.#end(this.#pending.photos);
  }

  async #end(unneeded: StoredPhoto[]): Promise<void> {
    const pending = this.#pending;
    this.#pending = null;
    const { originals } = this.#around;
    // Without a name, only the steps were stored.
    const files = unneeded.map(({ photo }) => photo.file).filter(Boolean);
    await Promise.all(files.map((file) => originals.remove(file)));
    pending?.stopGuarding();
  }

  #guardFiles(): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const { originals } = this.#around;
      originals.whileCopying(() => new Promise<void>((stop) => resolve(stop))).catch(reject);
    });
  }
}
