import { AppError, type ErrorCode } from '../../shared/errors.ts';

export interface BrowserPicture {
  width: number;
  height: number;
  /** The colors are Display P3, and otherwise sRGB. */
  isP3: boolean;
  /** Red, green and blue in turn. */
  samples: Uint8Array<ArrayBuffer>;
}

/** The same as in the decoder for the other formats. */
const MOST_PIXELS = 133_333_333;
/** Pixels to read at once. iPhones have small limits for the size of a canvas. */
const PIECE = 4_000_000;

const fail = (code: ErrorCode, message: string) => new AppError({ code, stage: 'decode', message });

function reserve(bytes: number): Uint8Array<ArrayBuffer> {
  try {
    return new Uint8Array(bytes);
  } catch (thrown) {
    throw fail('OUT_OF_MEMORY', String(thrown));
  }
}

/** Puts a picture together from pieces of whole rows, and leaves out the opacity. */
export function collectRows(
  width: number,
  height: number,
  read: (top: number, rows: number) => Uint8ClampedArray,
  piece = PIECE,
): Uint8Array<ArrayBuffer> {
  const samples = reserve(width * height * 3);
  const most = Math.max(1, Math.floor(piece / width));
  let to = 0;
  for (let top = 0; top < height; top += most) {
    const rgba = read(top, Math.min(most, height - top));
    for (let from = 0; from < rgba.length; from += 4) {
      samples[to++] = rgba[from] as number;
      samples[to++] = rgba[from + 1] as number;
      samples[to++] = rgba[from + 2] as number;
    }
  }
  return samples;
}

/**
 * Lets the browser decode an AVIF, for a worker. The browser turns it, and converts
 * the colors to Display P3, which has nearly all that cameras and phones save. Asking
 * for sRGB would cut them, and the numbers of the file are out of reach in some
 * browsers. The result always has 8 bits.
 */
export async function decodeAvif(file: Uint8Array<ArrayBuffer>): Promise<BrowserPicture> {
  const blob = new Blob([file], { type: 'image/avif' });
  const picture = await createImageBitmap(blob).catch((thrown: unknown) => {
    throw fail('IMAGE_NOT_DECODED', `the browser cannot decode this AVIF: ${String(thrown)}`);
  });
  try {
    const { width, height } = picture;
    // The file has been checked, but it may not say how large it is.
    if (width * height > MOST_PIXELS) {
      throw fail('IMAGE_TOO_LARGE', `${width} x ${height} is more than ${MOST_PIXELS} pixels`);
    }
    const rows = Math.min(height, Math.max(1, Math.floor(PIECE / width)));
    const colorSpace = 'display-p3';
    const context = new OffscreenCanvas(width, rows).getContext('2d', {
      colorSpace,
      willReadFrequently: true,
    });
    if (!context) throw fail('OUT_OF_MEMORY', `no canvas with ${width} x ${rows} pixels`);
    // Transparent parts are white, like in the other formats.
    context.fillStyle = '#fff';
    let isP3 = false;
    const samples = collectRows(width, height, (top, count) => {
      context.fillRect(0, 0, width, rows);
      context.drawImage(picture, 0, -top);
      const piece = context.getImageData(0, 0, width, count, { colorSpace });
      // Browsers without this option return sRGB.
      isP3 = piece.colorSpace === colorSpace;
      return piece.data;
    });
    return { width, height, isP3, samples };
  } finally {
    picture.close();
  }
}
