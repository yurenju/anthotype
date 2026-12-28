// How a photo looks after its edits. Small, because the list of the library
// needs it from the start; everything else comes later.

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

/** What the cloud calls an image. */
export const nameOf = ({ hash }: PictureFile): string => hash.slice(0, 8);
