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

/** The server may give a photo another id when it is announced. */
export function newIdOf(queue: Queued, id: string): string | null {
  const files = [...queue.files.values()];
  const file = files.find(({ photo }) => photo === id);
  const next = file && photoIds(files)(file);
  return next && next !== id ? next : null;
}

export const queuedPreviewOf = (queue: Queued, files: readonly QueuedFile[]): Blob | null =>
  files.map(({ id }) => queue.images.get(id)?.preview).find(Boolean) ?? null;
