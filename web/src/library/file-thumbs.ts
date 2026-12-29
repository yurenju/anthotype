// The small images below a photo that has several files, to switch between them.
import { type Photo, previewPath, thumbnailPath } from '../../../shared/library.ts';
import { nameOf } from '../sync/look.ts';
import type { EditedPicture } from '../sync/pictures.ts';
import { describeFormat } from './details.ts';
import { canOpen } from './edit-status.ts';
import { isNewer, lookOfFile } from './file-looks.ts';
import type { ShownFile } from './files.ts';

/** That is about as much as there is room for. */
const MAX_LABEL = 12;

const formatOf = ({ kind, name }: ShownFile) => (kind === 'raw' ? 'RAW' : describeFormat(name));
/** The end, because files of the same photo often begin alike. */
function shorten(name: string): string {
  const stem = name.replace(/\.[^.]+$/, '');
  return stem.length > MAX_LABEL ? `…${stem.slice(1 - MAX_LABEL)}` : stem;
}

/** Those that can be edited. The RAW comes last, after what a camera has made of it. */
export const inOrder = (files: readonly ShownFile[]): ShownFile[] => {
  const isRaw = ({ kind }: ShownFile) => Number(kind === 'raw');
  return files.filter(canOpen).toSorted((a, b) => isRaw(a) - isRaw(b));
};

/** Those that someone can switch between. None for a single one, or in the trash. */
export function filesToSwitch(
  files: readonly ShownFile[] | null | undefined,
  isInTrash: boolean,
): ShownFile[] {
  const all = inOrder(files ?? []);
  return isInTrash || all.length < 2 ? [] : all;
}

/** What to call each file: its format, unless another one has the same. */
export function labelFiles(files: readonly ShownFile[]): string[] {
  const isAlone = (label: (file: ShownFile) => string, file: ShownFile) =>
    files.every((other) => other === file || label(other) !== label(file));
  return files.map((file) => {
    if (isAlone(formatOf, file)) return formatOf(file);
    // Such as DNG and ORF.
    if (isAlone(({ name }) => describeFormat(name), file)) return describeFormat(file.name);
    return shorten(file.name);
  });
}

export interface FileThumb {
  /** From this device, or an address. Null when there is none yet. */
  image: Blob | string | null;
  isEdited: boolean;
}

/**
 * `own` is what this device has made of the edits, `made` of the file without
 * any, and `local` the photo while it is imported.
 */
export function thumbOfFile(
  id: string,
  photo: Photo | null,
  hash: string,
  own: EditedPicture | undefined,
  local: Blob | null,
  made: Blob | null = null,
): FileThumb {
  const look = lookOfFile(photo, hash, own)?.look ?? null;
  const isEdited = look !== null;
  // After a reset, it still is the picture of exactly this file.
  if (own && isNewer(photo, hash, own)) return { image: own.thumbnail.blob, isEdited };
  if (look) return { image: thumbnailPath(id, nameOf(look.thumbnail)), isEdited };
  if (made) return { image: made, isEdited };
  // It is large, but is wanted as soon as someone taps on it.
  const preview = photo?.files.find((file) => file.hash === hash)?.preview;
  if (preview && preview !== photo?.originalPreview) {
    return { image: previewPath(id, preview), isEdited };
  }
  // An older answer does not say how the photo was before its edits.
  const unedited = photo?.edits?.isShown ? null : (photo?.thumbnail ?? null);
  const original = photo?.originalThumbnail ?? unedited;
  return { image: original ? thumbnailPath(id, original) : local, isEdited };
}
