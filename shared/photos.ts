// Which files belong to the same photo. The page and the Worker both use it.

/** Without its folders. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * What the files of one shot share: the name without its extension and without
 * what a camera adds before it. A Pixel writes `PXL_1.RAW-01.COVER.jpg` and
 * `PXL_1.RAW-02.ORIGINAL.dng`. Such an addition is a dot and a word that starts
 * with a letter.
 *
 * This is deliberately narrower than "everything before the first dot". Many
 * names have dots of their own, and `scan.0001.tif` and `scan.0002.tif` or
 * `… at 10.30.05.jpeg` and `… at 10.45.10.jpeg` are different photos.
 *
 * Folders are ignored: some phones keep RAW files in their own folder.
 */
export const shotOf = (path: string): string =>
  nameOf(path).replace(/(?:\.[a-z][\w~-]*)*\.[^.]*$/i, '');

const extensionOf = (path: string): string => {
  const name = nameOf(path);
  return name.slice(name.lastIndexOf('.') + 1).toLowerCase();
};

/** The month of a local time (see shared/library.ts), for example 202612. */
export function monthOf(takenAt: number): number {
  const date = new Date(takenAt);
  return date.getUTCFullYear() * 100 + date.getUTCMonth() + 1;
}

export interface FileOfShot {
  name: string;
  /** Local time, or null when the file does not say it. */
  capturedAt: number | null;
}

export interface PhotoOfShot {
  /** The names of all its files. */
  names: readonly string[];
  /** Null when none of its files has a capture time. */
  capturedAt: number | null;
  /** Whether one of its files is in the same import as the new file, even if it was known before. */
  sameImport: boolean;
}

// Many formats only store seconds, so one file may know more than the other.
// Nor is it certain that a Pixel writes the same fraction into both files.
/** Capture times are the same when this is. */
export const startOfSecond = (time: number): number => Math.floor(time / 1000) * 1000;

/**
 * The photo that a new file belongs to, or null when it is a new photo. The
 * name alone is not enough, because the numbers of a camera repeat. Without a
 * capture time on both sides, only files of the same import belong together,
 * and only when there is no doubt: two files of the same format are two photos,
 * perhaps from two folders.
 */
export function findPhoto<P extends PhotoOfShot>(file: FileOfShot, photos: readonly P[]): P | null {
  const shot = shotOf(file.name);
  if (!shot) return null;
  const { capturedAt } = file;
  const candidates = photos.filter(({ names }) => names.some((name) => shotOf(name) === shot));
  if (capturedAt !== null) {
    const same = candidates.find(
      (photo) =>
        photo.capturedAt !== null && startOfSecond(photo.capturedAt) === startOfSecond(capturedAt),
    );
    if (same) return same;
  }
  const possible = candidates.filter(
    (photo) =>
      photo.sameImport &&
      (capturedAt === null || photo.capturedAt === null) &&
      !photo.names.some((name) => extensionOf(name) === extensionOf(file.name)),
  );
  return possible.length === 1 ? (possible[0] as P) : null;
}
