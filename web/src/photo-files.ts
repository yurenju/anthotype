/** A photo can be saved as two files, such as a JPEG and a DNG. */
export type Format = 'jpg' | 'dng';
export type Choice = Format | 'both';

export function formatOf(path: string): Format | null {
  if (/\.jpe?g$/i.test(path)) return 'jpg';
  return /\.dng$/i.test(path) ? 'dng' : null;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * What the files of one shot share. Everything after the first dot is left out,
 * because a Pixel puts more than the extension there: `PXL_1.RAW-01.COVER.jpg`
 * and `PXL_1.RAW-02.ORIGINAL.dng`. Folders are ignored: some phones keep RAW
 * files in their own folder.
 */
const shotOf = (path: string): string => nameOf(path).split('.', 1)[0] as string;

/** Android hides files that are still being written, as `.pending-…`. */
export const isPhoto = (path: string): boolean =>
  !nameOf(path).startsWith('.') && formatOf(path) !== null;

/** Shots that exist in both formats. */
export function pairedShots(paths: string[]): Set<string> {
  const shots = (format: Format) =>
    new Set(paths.filter((path) => isPhoto(path) && formatOf(path) === format).map(shotOf));
  const raw = shots('dng');
  return new Set([...shots('jpg')].filter((shot) => raw.has(shot)));
}

/**
 * Files to add: photos that were not in the folder at first. The choice only
 * drops a file when its shot also exists in the chosen format. Works from the
 * whole folder every time, so a DNG that is written later still replaces its JPEG.
 */
export function selectNew(paths: string[], known: ReadonlySet<string>, choice: Choice): string[] {
  const paired = pairedShots(paths);
  return paths.filter(
    (path) =>
      isPhoto(path) &&
      !known.has(path) &&
      (choice === 'both' || formatOf(path) === choice || !paired.has(shotOf(path))),
  );
}

/**
 * How all the files are named, without the date and time, to see what was not
 * recognized as a photo. Only the extension is kept of names that are not from
 * the Pixel camera, because they may be private.
 */
export function namePatterns(paths: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const path of paths) {
    // Android puts `.pending-1-` or `.trashed-1-` before the name.
    const [, hidden, name] = nameOf(path).match(/^(?:(\.[a-z]+)-\d+-)?(.*)$/s) ?? [];
    const pattern = /^PXL_\d{8}_\d+[A-Z0-9_.~-]*$/i.test(name ?? '')
      ? name?.replace(/^PXL_\d+_\d+/, 'PXL_#')
      : `other${name?.match(/\.[a-z0-9]{1,5}$/i)?.[0].toLowerCase() ?? ''}`;
    const key = hidden ? `${hidden}-#-${pattern}` : `${pattern}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
