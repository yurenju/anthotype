// Which file of a photo the library shows, and where the large picture of each
// one is. How a file looks without any edits is called plain here. The import
// only makes a plain picture of one file, usually the JPG.
import { type Photo, previewPath } from '../../../shared/library.ts';
import type { QueuedFile } from '../import/queue.ts';
import { mayDecideLook } from '../import/rules.ts';
import { nameOf } from '../sync/look.ts';
import type { EditedPicture } from '../sync/pictures.ts';
import { isNewer, lastEdited, lookOfFile } from './file-looks.ts';
import { inOrder } from './file-thumbs.ts';
import type { ShownFile } from './files.ts';
import type { Queued } from './queued.ts';

/** What is known about the files of one photo. All maps are by the hash of the file. */
export interface FilesSeen {
  files: readonly ShownFile[];
  /** From the cloud. */
  photo: Photo | null;
  /** What this device has made of the edits. */
  own: ReadonlyMap<string, EditedPicture>;
  /** The previews that the import still has. */
  imported: ReadonlyMap<string, Blob>;
  /** See `comingFile`. */
  coming: string | null;
  /** See `Opened.source`. */
  source: string | null;
  /** Plain pictures that were made on this device. */
  made: ReadonlyMap<string, Blob>;
}

export interface FilePicture {
  /** Another one looks different. */
  key: string;
  /** The large one, from this device or as an address. */
  image: Blob | string;
  /** Null: that of the image. */
  ratio: number | null;
  isPlain: boolean;
}

/** An older answer does not say how the photo was before its edits. */
export const originalPreviewOf = ({ preview, originalPreview, edits }: Photo): string | null =>
  originalPreview ?? (edits?.isShown ? null : preview);

/**
 * The file that the preview of the cloud belongs to. The import says so since
 * version 0010 of the database. Before that, a JPEG always came first, and the
 * preview followed the original. Without exactly one JPEG, nobody can tell: it
 * depends on which file was imported first. Then it is null.
 */
export function fileOfPreview(photo: Photo): string | null {
  const name = originalPreviewOf(photo);
  const said = name && photo.files.find(({ preview }) => preview === name)?.hash;
  if (said) return said;
  const drawn = photo.files.filter(({ stored, displayable }) => stored && displayable);
  const jpegs = drawn.filter(({ kind }) => kind === 'jpeg');
  const [only, another] = jpegs.length > 0 ? jpegs : drawn;
  return (!another && only?.hash) || null;
}

/** What a picture is called that the import still has, see `Opened.source`. */
export const fromImport = (hash: string): string => `import ${hash}`;

/**
 * The file in the import whose picture the library shows, or is going to. A JPEG
 * takes the place of any other file, and another file only fills a gap.
 */
export function comingFile(
  { images }: Pick<Queued, 'images'>,
  files: readonly QueuedFile[],
  photo: Photo | null,
): string | null {
  const isNext = (file: QueuedFile): boolean => {
    if (!images.has(file.id)) return false;
    if (!photo?.preview) return photo !== null || mayDecideLook(file);
    if (!file.photoId) return file.kind === 'jpeg' && !file.duplicate;
    return file.imagesToSend.includes('preview');
  };
  const next = files.filter(isNext);
  return (next.find(({ kind }) => kind === 'jpeg') ?? next[0])?.hash ?? null;
}

/** The file that the library shows when nobody has edited any. Null when nobody knows. */
export function usualFile({
  files,
  photo,
  coming,
}: Pick<FilesSeen, 'files' | 'photo' | 'coming'>): string | null {
  if (coming) return coming;
  if (photo?.preview) return fileOfPreview(photo);
  // There is no picture yet. The import is going to prefer the JPEG.
  const isDrawn = ({ hash }: ShownFile) =>
    photo?.files.find((file) => file.hash === hash)?.displayable !== false;
  const drawn = inOrder(files).filter(isDrawn);
  return (drawn.find(({ kind }) => kind === 'jpeg') ?? drawn[0])?.hash ?? null;
}

/**
 * The file of a picture from this device that is on the screen already. The
 * library may be about to replace it, but until then it counts.
 */
function fileOnScreen({ files, own, source }: FilesSeen): string | null {
  const isThis = ({ hash }: ShownFile) => {
    const mine = own.get(hash);
    return source === fromImport(hash) || (mine?.isOriginal && nameOf(mine.preview) === source);
  };
  return (source && files.find(isThis)?.hash) || null;
}

/** Null when nobody knows. */
export function shownFileOf(seen: FilesSeen): string | null {
  const { files, photo, own } = seen;
  const hashes = files.map(({ hash }) => hash);
  const edited = lastEdited(hashes, photo, own)?.hash;
  if (edited) return edited;
  const isOld = photo?.files.every(({ edits }) => edits === undefined);
  const older = isOld && photo?.edits?.isShown ? photo.edits.file : null;
  return older ?? fileOnScreen(seen) ?? usualFile(seen);
}

/** Null when nobody has made it yet. */
export function pictureOfFile(seen: FilesSeen, hash: string): FilePicture | null {
  const { photo, own, imported, made } = seen;
  const mine = own.get(hash);
  const look = lookOfFile(photo, hash, mine)?.look;
  if (look) {
    const { preview, ratio } = look;
    return {
      ...{ key: nameOf(look.thumbnail), ratio, isPlain: false },
      image: typeof preview === 'string' ? previewPath(photo?.id ?? '', preview) : preview.blob,
    };
  }
  const reset = mine?.isOriginal && isNewer(photo, hash, mine) ? mine.preview.blob : null;
  const stored =
    photo?.files.find((file) => file.hash === hash)?.preview ??
    (photo && fileOfPreview(photo) === hash ? originalPreviewOf(photo) : null);
  const image =
    made.get(hash) ??
    reset ??
    imported.get(hash) ??
    (photo && stored ? previewPath(photo.id, stored) : null);
  return image === null ? null : { key: 'plain', image, ratio: null, isPlain: true };
}
