// Which file of a photo the library shows, and where the large picture of each
// one is. How a file looks without any edits is called plain here. The import
// only makes a plain picture of one file, usually the JPG.
import { type Photo, previewPath } from '../../../shared/library.ts';
import { nameOf } from '../sync/look.ts';
import type { EditedPicture } from '../sync/pictures.ts';
import { isNewer, lastEdited, lookOfFile } from './file-looks.ts';
import { inOrder } from './file-thumbs.ts';
import type { ShownFile } from './files.ts';

/** What is known about the files of one photo. All maps are by the hash of the file. */
export interface FilesSeen {
  files: readonly ShownFile[];
  /** From the cloud. */
  photo: Photo | null;
  /** What this device has made of the edits. */
  own: ReadonlyMap<string, EditedPicture>;
  /** The previews that the import still has, the one that it shows first. */
  imported: ReadonlyMap<string, Blob>;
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
const originalPreviewOf = ({ preview, originalPreview, edits }: Photo): string | null =>
  originalPreview ?? (edits?.isShown ? null : preview);

/**
 * The file that the library shows when nobody has edited any. The cloud knows it
 * since the import says so. Before that, the import has preferred the JPG, too.
 */
export function usualFile({ files, photo, imported }: Omit<FilesSeen, 'own' | 'made'>) {
  const name = photo && originalPreviewOf(photo);
  const said = name ? photo?.files.find(({ preview }) => preview === name)?.hash : undefined;
  const [first] = imported.keys();
  const isDrawn = ({ hash }: ShownFile) =>
    photo?.files.find((file) => file.hash === hash)?.displayable !== false;
  const drawn = inOrder(files).filter(isDrawn);
  const guess = drawn.find(({ kind }) => kind === 'jpeg') ?? drawn[0];
  return said ?? first ?? guess?.hash ?? null;
}

export function shownFileOf(seen: FilesSeen): string | null {
  const { files, photo, own } = seen;
  const hashes = files.map(({ hash }) => hash);
  const edited = lastEdited(hashes, photo, own)?.hash;
  if (edited) return edited;
  const isOld = photo?.files.every(({ edits }) => edits === undefined);
  return (isOld && photo?.edits?.isShown ? photo.edits.file : null) ?? usualFile(seen);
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
    (photo && usualFile(seen) === hash ? originalPreviewOf(photo) : null);
  const image =
    made.get(hash) ??
    reset ??
    imported.get(hash) ??
    (photo && stored ? previewPath(photo.id, stored) : null);
  return image === null ? null : { key: 'plain', image, ratio: null, isPlain: true };
}
