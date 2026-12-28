// All files of one photo, from the cloud and from those that wait on this
// device.
import type { FileDetails, FileKind, PhotoFile } from '../../../shared/library.ts';
import type { QueuedFile } from '../import/queue.ts';
import { needsCopy } from '../import/rules.ts';

export interface ShownFile {
  hash: string;
  name: string;
  size: number;
  kind: FileKind;
  details: FileDetails;
  /** `waiting` may also be on another device. */
  state: 'stored' | 'waiting' | 'failed';
  /** The name of the copy that the import still has on this device. */
  copy: string | null;
}

export function mergeFiles(theirs: readonly PhotoFile[], mine: readonly QueuedFile[]): ShownFile[] {
  const files = new Map<string, ShownFile>();
  for (const { hash, name, size, kind, details, stored } of theirs) {
    const state = stored ? 'stored' : 'waiting';
    files.set(hash, { hash, name, size, kind, details, state, copy: null });
  }
  for (const queued of mine) {
    const { hash, name, size, kind, details, stored, failure } = queued;
    // The cloud keeps the name of the first import.
    const file: ShownFile = files.get(hash) ?? {
      ...{ hash, name, size, kind, details, state: 'waiting', copy: null },
    };
    if (needsCopy(queued)) file.copy = queued.id;
    if (stored) file.state = 'stored';
    else if (failure && file.state === 'waiting') file.state = 'failed';
    files.set(hash, file);
  }
  return [...files.values()].toSorted((a, b) => (a.name < b.name ? -1 : 1));
}
