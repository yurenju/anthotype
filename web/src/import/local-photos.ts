// How the photos look that still wait on this device.
import type { LocalPhoto } from '../library/library.ts';
import type { QueuedFile, QueuedImages } from './queue.ts';
import { photoIds } from './rules.ts';

/** Its original is not in the cloud. */
const hasFailed = ({ stored, failure }: QueuedFile): boolean => failure !== null && !stored;

/**
 * Once the original is safe and the list of the library says so (`settled`),
 * that list is right, even when the images are still missing.
 */
export function localPhotosOf(
  files: readonly QueuedFile[],
  images: ReadonlyMap<string, QueuedImages>,
  settled: ReadonlySet<string>,
): LocalPhoto[] {
  const photos = new Map<string, LocalPhoto>();
  const idOf = photoIds(files);
  // The first file with a picture decides how it looks.
  const hasPicture = ({ id }: QueuedFile) => (images.has(id) ? 0 : 1);
  for (const file of files.toSorted((a, b) => hasPicture(a) - hasPicture(b))) {
    if (file.stored && settled.has(file.id)) continue;
    const id = idOf(file);
    const known = photos.get(id);
    if (known) {
      if (hasFailed(file)) known.state = 'failed';
      known.displayable ||= file.displayable;
      continue;
    }
    const { modifiedAt, modifiedOffset, ratio, color, name, displayable } = file;
    photos.set(id, {
      id,
      takenAt: file.capturedAt ?? modifiedAt + modifiedOffset * 60_000,
      ...{ ratio, color, name, displayable },
      thumbnail: images.get(file.id)?.thumbnail ?? null,
      state: hasFailed(file) ? 'failed' : 'waiting',
    });
  }
  return [...photos.values()];
}

const isEqual = (a: LocalPhoto, b: LocalPhoto | undefined): boolean =>
  b !== undefined && (Object.keys(a) as (keyof LocalPhoto)[]).every((key) => a[key] === b[key]);

export const areEqual = (a: readonly LocalPhoto[], b: readonly LocalPhoto[]): boolean =>
  a.length === b.length && a.every((photo, index) => isEqual(photo, b[index]));
