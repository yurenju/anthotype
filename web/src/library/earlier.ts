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

/** The ids of those that nobody imports yet. `queued`: the hashes that an import has. */
export const findEarlier = (
  { photos, problems }: SyncStatus,
  queued: ReadonlySet<string>,
): string[] =>
  [...(photos ?? [])]
    .filter(([id, { bytes }]) => bytes > 0 && problems.get(id) === 'FILE_UNKNOWN')
    .map(([id]) => id)
    .filter((id) => !queued.has(id));

export interface EarlierSurroundings {
  records: Pick<Records, 'tryListPhotos'>;
  tryOpen: (file: string) => Promise<Result<File>>;
  readMetadata: (file: Blob) => Promise<Metadata>;
  importer: {
    /** Resolves to why nothing can be imported. */
    start(): Promise<ErrorCode | null>;
    import(photos: readonly ChosenPhoto[]): void;
  };
}

async function toChosen(
  { name, addedAt }: DevicePhoto,
  original: File,
  readMetadata: EarlierSurroundings['readMetadata'],
): Promise<ChosenFile> {
  // Its time in OPFS is when it was copied, and its name there says nothing.
  const file = new File([original], name, { lastModified: addedAt });
  const sorted = sortFile(name);
  // It could be edited, so it is a RAW, whatever its name says.
  const type =
    sorted.is === 'photo' ? sorted : ({ kind: 'raw', displayable: true, label: 'RAW' } as const);
  const { kind, displayable, label } = type;
  const metadata = await readMetadata(file).catch(() => null);
  return { ...{ file, name, folder: '', kind, displayable, label }, metadata, known: false };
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
    } else unreadable++;
  }
  if (files.length > 0) importer.import(groupFiles(files));
  return { unreadable };
}
