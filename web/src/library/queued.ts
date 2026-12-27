// What the queue of the import knows about one photo.
import { queue, type QueuedFile } from '../import/queue.ts';

/** `idOf` says how the library calls the photo of a file, see `LocalPhoto`. */
function readQueue() {
  const files = [...queue.files.values()];
  // One file of a photo may be announced and the other one not yet.
  const ids = new Map<string, string>();
  for (const { photo, photoId } of files) if (photoId) ids.set(photo, photoId);
  const idOf = ({ photo, photoId }: QueuedFile) => photoId ?? ids.get(photo) ?? photo;
  return { files, idOf };
}

export function queuedFilesOf(id: string): QueuedFile[] {
  const { files, idOf } = readQueue();
  return files.filter((file) => idOf(file) === id);
}

/** The server may give a photo another id when it is announced. */
export function newIdOf(id: string): string | null {
  const { files, idOf } = readQueue();
  const file = files.find(({ photo }) => photo === id);
  const next = file && idOf(file);
  return next && next !== id ? next : null;
}

export const queuedPreviewOf = (files: readonly QueuedFile[]): Blob | null =>
  files.map(({ id }) => queue.images.get(id)?.preview).find(Boolean) ?? null;
