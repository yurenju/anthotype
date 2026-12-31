// Thumbnails and previews of a finished picture, for the page and for workers.

export const THUMBNAIL = 400;
export const PREVIEW = 2560;

/** A picture on a canvas of its own, and how to read it. */
export interface Shrunk {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
}

/** Reads the image before it returns. */
export function shrink(image: CanvasImageSource & Size, longEdge: number): Shrunk {
  const scale = Math.min(1, longEdge / Math.max(image.width, image.height));
  const [width, height] = [image.width, image.height].map((side) =>
    Math.max(1, Math.round(side * scale)),
  ) as [number, number];
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2d canvas');
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  return { canvas, context };
}
/** Quarter turns to the right. */
export function turned(picture: Shrunk, turns: number): Shrunk {
  if (turns % 4 === 0) return picture;
  const { width, height } = picture.canvas;
  const canvas =
    turns % 2 ? new OffscreenCanvas(height, width) : new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2d canvas');
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((turns * Math.PI) / 2);
  context.drawImage(picture.canvas, -width / 2, -height / 2);
  return { canvas, context };
}
interface Size {
  width: number;
  height: number;
}

/** 0xRRGGBB */
export function averageOf({ canvas, context }: Shrunk): number {
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const sum = [0, 0, 0];
  for (let at = 0; at < data.length; at += 4) {
    for (const channel of [0, 1, 2]) sum[channel] = (sum[channel] ?? 0) + (data[at + channel] ?? 0);
  }
  return sum.reduce((color, value) => color * 256 + Math.round(value / (data.length / 4)), 0);
}

/** Browsers that cannot write WebP, such as Safari, answer with PNG, which is far too large. */
export async function encode(
  { canvas }: Pick<Shrunk, 'canvas'>,
  webp: number,
  jpeg: number,
): Promise<Blob> {
  const picture = await canvas.convertToBlob({ type: 'image/webp', quality: webp });
  if (picture.type === 'image/webp') return picture;
  return canvas.convertToBlob({ type: 'image/jpeg', quality: jpeg });
}

/** SHA-256 in hex. */
export async function digest(bytes: ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
