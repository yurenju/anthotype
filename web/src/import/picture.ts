// Which program can read which file.
import { isHeic } from '../heic.ts';
import type { PhotoKind } from '../params.ts';
import type { ImagesRequest } from './images.worker.ts';

/** `width` and `height` are of the whole photo, and `image` may be smaller. */
export interface Picture<Image = ImageBitmap> {
  image: Image;
  width: number;
  height: number;
  /** Missing when the browser has read it. That is always an image. */
  photoKind?: PhotoKind;
}
export interface SmallTiff {
  png: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

interface Programs<Image> {
  /** The decoder and the engine, for a RAW or a HEIC. */
  develop(file: Blob): Promise<Picture<Image>>;
  /** No browser but Safari can read a TIFF. */
  decodeTiff(file: Blob): Promise<SmallTiff>;
  /** The browser. */
  read(file: Blob): Promise<Image>;
  /** Everything is loaded that this file needs. The others say it themselves. */
  ready(): void;
}

export async function openPicture<Image extends { width: number; height: number }>(
  { kind, file }: ImagesRequest,
  programs: Programs<Image>,
): Promise<Picture<Image>> {
  // Only Safari can read a HEIC, and on every device it should look the same.
  if (kind === 'raw' || (kind !== 'tiff' && (await isHeic(file)))) return programs.develop(file);
  if (kind === 'tiff') {
    const { png, width, height } = await programs.decodeTiff(file);
    return { image: await programs.read(new Blob([png], { type: 'image/png' })), width, height };
  }
  programs.ready();
  const image = await programs.read(file);
  return { image, width: image.width, height: image.height };
}
