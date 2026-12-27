// Which files belong to the same photo. The page and the Worker both use it.

/** Without its folders. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * What the files of one shot share. Everything after the first dot is left out,
 * because a Pixel puts more than the extension there: `PXL_1.RAW-01.COVER.jpg`
 * and `PXL_1.RAW-02.ORIGINAL.dng`. Folders are ignored: some phones keep RAW
 * files in their own folder.
 */
export const shotOf = (path: string): string => nameOf(path).split('.', 1)[0] as string;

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
  /** Whether one of its files came with the same import as the new file. */
  sameImport: boolean;
}

// Many formats only store seconds, so one file may know more than the other.
const sameSecond = (a: number, b: number) => Math.floor(a / 1000) === Math.floor(b / 1000);

/**
 * The photo that a new file belongs to, or null when it is a new photo. The
 * name alone is not enough, because the numbers of a camera repeat. Without a
 * capture time on both sides, only files of the same import belong together,
 * and only when there is no doubt: another file with the very same name comes
 * from another folder and is another photo.
 */
export function findPhoto<P extends PhotoOfShot>(file: FileOfShot, photos: readonly P[]): P | null {
  const shot = shotOf(file.name);
  if (!shot) return null;
  const { capturedAt } = file;
  const candidates = photos.filter(({ names }) => names.some((name) => shotOf(name) === shot));
  if (capturedAt !== null) {
    const same = candidates.find(
      (photo) => photo.capturedAt !== null && sameSecond(photo.capturedAt, capturedAt),
    );
    if (same) return same;
  }
  const possible = candidates.filter(
    (photo) =>
      photo.sameImport &&
      (capturedAt === null || photo.capturedAt === null) &&
      !photo.names.some((name) => nameOf(name) === nameOf(file.name)),
  );
  return possible.length === 1 ? (possible[0] as P) : null;
}
