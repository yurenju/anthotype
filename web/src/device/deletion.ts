// Deletes photos of this device, so that the last time can be undone.
//
// The records go at once and are kept in memory. The originals stay until
// someone cannot want them back anymore. If the page is closed before that,
// they are files without a record, which `removeLeftovers` finds the next time.
import { ok, type Result } from '../../../shared/result.ts';
import type { DeviceSurroundings } from './photos.ts';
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

  /** All that no other tab has open, or none of them when that fails. */
  async tryDelete(ids: readonly string[]): Promise<Result<Deleted>> {
    await this.finish();
    const { records, tryHold } = this.#around;
    // Another tab that wants one of them waits, because this only takes a moment.
    const holds = await Promise.all(ids.map((id) => tryHold(id, () => {})));
    const elsewhere = ids.filter((_, i) => !holds[i]);
    const free = ids.filter((_, i) => holds[i]);
    // Before the records are gone, or another tab could take the files for leftovers.
    const stopGuarding = await this.#guardFiles();
    const taken = await records.tryTake(free);
    for (const hold of holds) await hold?.release();
    if (!taken.ok || taken.value.length === 0) {
      stopGuarding();
      return taken.ok ? ok({ photos: [], elsewhere }) : taken;
    }
    this.#pending = { photos: taken.value, stopGuarding };
    return ok({ photos: taken.value.map(({ photo }) => photo), elsewhere });
  }

  /** Brings back what was deleted last. When it fails, it can be tried again. */
  async tryUndo(): Promise<Result<null>> {
    const pending = this.#pending;
    if (!pending) return ok(null);
    const restored = await this.#around.records.tryPutBack(pending.photos);
    if (!restored.ok) return restored;
    // Someone has chosen the same file again in another tab, which counts.
    const there = new Set(restored.value);
    await this.#end(pending.photos.filter(({ photo }) => !there.has(photo.id)));
    return ok(null);
  }

  /** From now on, it cannot be undone, and the space is free. */
  async finish(): Promise<void> {
    if (this.#pending) await this.#end(this.#pending.photos);
  }

  async #end(unneeded: StoredPhoto[]): Promise<void> {
    const pending = this.#pending;
    this.#pending = null;
    const { originals } = this.#around;
    await Promise.all(unneeded.map(({ photo }) => originals.remove(photo.file)));
    pending?.stopGuarding();
  }

  #guardFiles(): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const { originals } = this.#around;
      originals.whileCopying(() => new Promise<void>((stop) => resolve(stop))).catch(reject);
    });
  }
}
