// What the queue of the import knows about one photo.
import type { QueuedFile, QueuedImages } from '../import/queue.ts';
import { photoIds } from '../import/rules.ts';

export interface Queued {
  readonly files: ReadonlyMap<string, QueuedFile>;
  readonly images: ReadonlyMap<string, QueuedImages>;
}

export function queuedFilesOf(queue: Queued, id: string): QueuedFile[] {
  const files = [...queue.files.values()];
  const idOf = photoIds(files);
  return files.filter((file) => idOf(file) === id);
}

/** The server may give a photo another id when it is announced. These have one. */
export function newIds(queue: Queued): Map<string, string> {
  const files = [...queue.files.values()];
  const idOf = photoIds(files);
  const ids = new Map<string, string>();
  // The first file of a photo decides.
  for (const file of files) if (!ids.has(file.photo)) ids.set(file.photo, idOf(file));
  return new Map([...ids].filter(([before, id]) => before !== id));
}
export const newIdOf = (queue: Queued, id: string): string | null => newIds(queue).get(id) ?? null;

/** Photos that the cloud has not heard of. */
export function notAnnounced(queue: Queued): Set<string> {
  const files = [...queue.files.values()];
  const idOf = photoIds(files);
  const isKnown = (file: QueuedFile) => (file.photoId ?? file.joins) !== null;
  const known = new Set(files.filter(isKnown).map(idOf));
  return new Set(files.map(idOf).filter((id) => !known.has(id)));
}

export const queuedPreviewOf = (queue: Queued, files: readonly QueuedFile[]): Blob | null =>
  files.map(({ id }) => queue.images.get(id)?.preview).find(Boolean) ?? null;
