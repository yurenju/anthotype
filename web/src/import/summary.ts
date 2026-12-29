// What the page says about the files of the queue.
import type { ErrorCode } from '../../../shared/errors.ts';
import type { QueuedFile } from './queue.ts';
import { sortDuplicates } from './rules.ts';
import type { Uploading } from './status.ts';

/** What the records do not say. */
interface Progress {
  bytesSentOf: (id: string) => number;
  bytesPerSecond: number | null;
  /** The decoder or the engine could not be loaded. */
  cannotDraw: boolean;
  /** Files of the last import whose content was here before. */
  duplicates: readonly { name: string; hash: string }[];
  trouble: ErrorCode | null;
  /** By the id that the cloud uses. */
  isInTrash: (photoId: string) => boolean;
}

export function summarize(files: readonly QueuedFile[], progress: Progress): Uploading {
  const photos = new Map<string, boolean>();
  let [bytes, bytesDone] = [0, 0];
  for (const file of files) {
    photos.set(file.photo, (photos.get(file.photo) ?? true) && file.stored);
    if (file.duplicate) continue;
    bytes += file.size;
    bytesDone += file.stored ? file.size : progress.bytesSentOf(file.id);
  }
  const { bytesPerSecond: speed } = progress;
  const problems = (isStored: boolean) =>
    files.flatMap(({ name, stored, failure }) =>
      failure && stored === isStored ? [{ name, code: failure }] : [],
    );
  // Someone may have taken some out by now, or deleted what was imported before.
  const isInTrash = ({ photoId }: QueuedFile) => photoId !== null && progress.isInTrash(photoId);
  const again = new Set(progress.duplicates.map(({ hash }) => hash));
  const trashed = files.filter(
    (file) => (file.trashed || file.duplicate || again.has(file.hash)) && isInTrash(file),
  );
  const hashes = new Set(trashed.map(({ hash }) => hash));
  const rest = progress.duplicates.filter(({ hash }) => !hashes.has(hash));
  const { inLibrary, waiting } = sortDuplicates(rest, files);
  const names = files
    .filter(({ duplicate, stored, hash }) => duplicate && stored && !hashes.has(hash))
    .map(({ name }) => name);
  return {
    busy: files.some((file) => !file.stored && !file.failure),
    photos: photos.size,
    photosDone: [...photos.values()].filter(Boolean).length,
    bytes,
    bytesDone,
    failed: problems(false),
    withoutImages: problems(true),
    imagesLater: progress.cannotDraw ? files.filter(({ needsImages }) => needsImages).length : 0,
    duplicates: [...inLibrary, ...names],
    waitingDuplicates: waiting,
    inTrash: new Set(trashed.map(({ photoId }) => photoId)).size,
    minutesLeft: speed && Math.max(1, Math.ceil((bytes - bytesDone) / speed / 60)),
    trouble: progress.trouble,
  };
}
