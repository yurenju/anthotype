// How a photo looks after its edits. Small, because the list of the library
// needs it from the start; everything else comes later.
import type { StoredLook } from '../../../shared/edits.ts';

export interface PictureFile {
  blob: Blob;
  /** SHA-256, in hex. */
  hash: string;
}
/** The images that the library shows. */
export interface Look {
  /** Long edge 400. */
  thumbnail: PictureFile;
  /** Long edge 2560. */
  preview: PictureFile;
  /** Width / height. */
  ratio: number;
  /** 0xRRGGBB, the average. */
  color: number;
}

export interface ShownLook extends Look {
  /** Nothing is left of the edits. The library has images of that already. */
  isOriginal: boolean;
}

/** What the library shows until the cloud says the same: from here, or from what it said. */
export type OwnLook = ShownLook | StoredLook;
export const isStored = (look: OwnLook): look is StoredLook => typeof look.thumbnail === 'string';

/** What the cloud calls an image. */
export const nameOf = (image: PictureFile | string): string =>
  typeof image === 'string' ? image : image.hash.slice(0, 8);
