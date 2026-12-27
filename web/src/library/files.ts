// All files of one photo, from the cloud and from those that wait on this
// device.
import type { FileDetails, PhotoFile } from '../../../shared/library.ts';
import type { QueuedFile } from '../import/queue.ts';

export interface ShownFile {
  hash: string;
  name: string;
  size: number;
  details: FileDetails;
  /** `waiting` may also be on another device. */
  state: 'stored' | 'waiting' | 'failed';
}

export function mergeFiles(theirs: readonly PhotoFile[], mine: readonly QueuedFile[]): ShownFile[] {
  const files = new Map<string, ShownFile>();
  for (const { hash, name, size, details, stored } of theirs) {
    files.set(hash, { hash, name, size, details, state: stored ? 'stored' : 'waiting' });
  }
  for (const { hash, name, size, details, stored, failure } of mine) {
    // The cloud keeps the name of the first import.
    const file = files.get(hash) ?? { hash, name, size, details, state: 'waiting' };
    if (stored) file.state = 'stored';
    else if (failure && file.state === 'waiting') file.state = 'failed';
    files.set(hash, file);
  }
  return [...files.values()].toSorted((a, b) => (a.name < b.name ? -1 : 1));
}
