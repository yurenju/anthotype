// How the photos look that still wait on this device.
import type { LocalPhoto } from '../library/library.ts';
import type { QueuedFile, QueuedImages } from './queue.ts';
import { mayDecideLook, photoIds } from './rules.ts';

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
  const pictureOf = (file: QueuedFile) =>
    (mayDecideLook(file) && images.get(file.id)?.thumbnail) || null;
  const isWithout = (file: QueuedFile) => Number(!pictureOf(file));
  for (const file of files.toSorted((a, b) => isWithout(a) - isWithout(b))) {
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
      thumbnail: pictureOf(file),
      state: hasFailed(file) ? 'failed' : 'waiting',
    });
  }
  return [...photos.values()];
}

/** Those of the usual import. The files of the others are still in their folder. */
export function countOwn(
  local: ReadonlyMap<string, unknown>,
  files: readonly QueuedFile[],
): number {
  const idOf = photoIds(files);
  const own = new Set(files.filter(({ lightroom }) => lightroom === undefined).map(idOf));
  return [...local.keys()].filter((id) => own.has(id)).length;
}

const isEqual = (a: LocalPhoto, b: LocalPhoto | undefined): boolean =>
  b !== undefined && (Object.keys(a) as (keyof LocalPhoto)[]).every((key) => a[key] === b[key]);

export const areEqual = (a: readonly LocalPhoto[], b: readonly LocalPhoto[]): boolean =>
  a.length === b.length && a.every((photo, index) => isEqual(photo, b[index]));
