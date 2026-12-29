// Photos that someone has edited on this device before there was a library, or
// that came from elsewhere. An import takes them along. Their records stay, so
// the sync sends the steps as soon as the library knows the original. When
// that stops half-way, the next visit finds the same photos again.
import type { ErrorCode } from '../../../shared/errors.ts';
import type { Result } from '../../../shared/result.ts';
import type { DevicePhoto, Records } from '../device/records.ts';
import { type ChosenFile, type ChosenPhoto, groupFiles } from '../import/chosen.ts';
import type { Metadata } from '../import/exif.ts';
import { sortFile } from '../import/format.ts';
import type { SyncStatus } from '../sync/status.ts';

/**
 * The ids of those that nobody imports yet. `queued`: the hashes that an import has.
 * `library`: the id of the one that the cloud has now. When it had everything about a photo
 * and does not know it anymore, someone has deleted it for good.
 */
export const findEarlier = (
  { photos, problems }: SyncStatus,
  queued: ReadonlySet<string>,
  library: string | null,
): string[] =>
  [...(photos ?? [])]
    .filter(([id, { bytes }]) => bytes > 0 && problems.get(id) === 'FILE_UNKNOWN')
    .filter(([, { isSynced, library: last }]) => !isSynced || last === null || last !== library)
    .map(([id]) => id)
    .filter((id) => !queued.has(id));

export interface EarlierSurroundings {
  records: Pick<Records, 'tryChange' | 'tryListPhotos'>;
  tryOpen: (file: string) => Promise<Result<File>>;
  readMetadata: (file: Blob) => Promise<Metadata>;
  importer: {
    /** Resolves to why nothing can be imported. */
    start(): Promise<ErrorCode | null>;
    import(photos: readonly ChosenPhoto[]): void;
  };
}

const NAMELESS_RAW = { kind: 'raw', displayable: true, label: 'RAW' } as const;
const NAMELESS_IMAGE = { kind: 'jpeg', displayable: true, label: 'JPG' } as const;

async function toChosen(
  { name, addedAt, kind: edited }: DevicePhoto,
  original: File,
  readMetadata: EarlierSurroundings['readMetadata'],
): Promise<ChosenFile> {
  // Its time in OPFS is when it was copied, and its name there says nothing.
  const file = new File([original], name, { lastModified: addedAt });
  const sorted = sortFile(name);
  // It could be edited, whatever its name says. An image without an extension
  // counts as a JPEG, because the library opens other kinds only by their name.
  const known = edited === 'image' ? NAMELESS_IMAGE : NAMELESS_RAW;
  const type = sorted.is === 'photo' ? sorted : known;
  const { kind, displayable, label } = type;
  const metadata = await readMetadata(file).catch(() => null);
  return { ...{ file, name, folder: '', kind, displayable, label }, metadata, known: false };
}

/** The original is gone, so nobody has to offer it again. Its steps stay. */
async function forgetFile({ id, file }: DevicePhoto, records: EarlierSurroundings['records']) {
  const forgotten = await records.tryChange(id, 'photo', ({ photo }) =>
    photo?.file === file
      ? { result: null, change: { photo: { ...photo, file: '' } } }
      : { result: null },
  );
  if (!forgotten.ok) console.warn(forgotten.error);
}

/** Resolves to how many originals cannot be read, or to why nothing was imported. */
export async function importEarlier(
  ids: readonly string[],
  { records, tryOpen, readMetadata, importer }: EarlierSurroundings,
): Promise<{ unreadable: number } | { problem: ErrorCode }> {
  const problem = await importer.start();
  if (problem) return { problem };
  const listed = await records.tryListPhotos();
  if (!listed.ok) return { problem: listed.error.code };
  const wanted = new Set(ids);
  const files: ChosenFile[] = [];
  let unreadable = 0;
  for (const photo of listed.value) {
    if (!wanted.has(photo.id) || !photo.file) continue;
    const original = await tryOpen(photo.file);
    if (original.ok && original.value.size === photo.size) {
      files.push(await toChosen(photo, original.value, readMetadata));
    } else {
      unreadable++;
      if (!original.ok && original.error.code === 'DEVICE_FILE_MISSING')
        await forgetFile(photo, records);
    }
  }
  if (files.length > 0) importer.import(groupFiles(files));
  return { unreadable };
}
