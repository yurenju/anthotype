// Makes the thumbnail and the preview of a photo that is on this device. RAW
// files and HEIC look like in the editor before any edit. The decoder and the engine
// only load for the first file that needs them.
import { AppError, type ErrorInfo, toAppError } from '../../../shared/errors.ts';
import type { FileKind } from '../../../shared/library.ts';
import { tryDecodePhoto, tryDecodeTiff } from '../decoder.ts';
import { initialParams, type PhotoKind } from '../params.ts';
import { whenLoaded } from '../program.ts';
import { averageOf, encode, PREVIEW, shrink, THUMBNAIL, turned } from '../shrink.ts';
import type { WebEngine } from '../wasm/web-engine.js';
import { openPicture, type Picture, type SmallTiff } from './picture.ts';

export interface ImagesRequest {
  kind: FileKind;
  file: Blob;
  /** Quarter turns to the right, after everything that the file says about it. */
  turns?: number;
}
export interface Images {
  /** WebP, long edge 400. */
  thumbnail: Blob;
  /** Long edge 2560. */
  preview: Blob;
  /** 0xRRGGBB, the average. */
  color: number;
  /** Of the whole photo, the way it is shown. */
  width: number;
  height: number;
  /** What the decoder has made of it. */
  photoKind: PhotoKind;
}
/** `ready` comes first, when everything is loaded that this file needs. */
export type ImagesReply = { ready: true } | Images | { error: ErrorInfo };

let engine: WebEngine | null = null;

async function loadEngine(): Promise<typeof WebEngine> {
  const [{ default: init, WebEngine }, { default: url }] = await Promise.all([
    import('../wasm/web-engine.js'),
    import('../wasm/web-engine_bg.wasm?url'),
  ]);
  await init({ module_or_path: url });
  return WebEngine;
}

function openEngine(Engine: typeof WebEngine): Promise<WebEngine> {
  const open = (backend: string) => Engine.createInWorker(new OffscreenCanvas(1, 1), backend);
  // Only some browsers have WebGPU in a worker.
  return open('webgpu').catch(() => open('webgl2'));
}

const ready = () => self.postMessage({ ready: true } satisfies ImagesReply);

async function develop(file: Blob): Promise<Picture> {
  const Engine = await whenLoaded(loadEngine(), 'images');
  const photo = await tryDecodePhoto(file, ready);
  if (!photo.ok) throw photo.error;
  const { info, infoJson, samples } = photo.value;
  engine ??= await openEngine(Engine);
  await engine.loadPhoto(info.kind, infoJson, samples, PREVIEW);
  engine.setParams(JSON.stringify(initialParams(info.kind)));
  const pixels = await engine.readPixels();
  const { width, height } = pixels;
  const rgba = new Uint8ClampedArray(pixels.rgba8.buffer as ArrayBuffer);
  pixels.free();
  const image = await createImageBitmap(new ImageData(rgba, width, height));
  const { crop, orientation, kind } = info;
  const size =
    orientation > 4
      ? { width: crop.height, height: crop.width }
      : { width: crop.width, height: crop.height };
  return { image, ...size, photoKind: kind };
}

/** Turned like EXIF says, and with its colors converted to sRGB when it is drawn. */
async function read(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (thrown) {
    const message = String(thrown);
    throw new AppError({ code: 'IMAGE_UNREADABLE', stage: 'images', message });
  }
}

const decodeTiff = async (file: Blob): Promise<SmallTiff> => {
  const small = await tryDecodeTiff(file, PREVIEW, ready);
  if (!small.ok) throw small.error;
  return small.value;
};

async function make(request: ImagesRequest): Promise<Images> {
  const {
    image,
    width,
    height,
    photoKind = 'image',
  } = await openPicture(request, { develop, decodeTiff, read, ready });
  try {
    const { turns = 0 } = request;
    const preview = turned(shrink(image, PREVIEW), turns);
    const thumbnail = shrink(preview.canvas, THUMBNAIL);
    return {
      thumbnail: await thumbnail.canvas.convertToBlob({ type: 'image/webp', quality: 0.8 }),
      preview: await encode(preview, 0.85, 0.9),
      color: averageOf(thumbnail),
      ...(turns % 2 ? { width: height, height: width } : { width, height }),
      photoKind,
    };
  } finally {
    image.close();
  }
}

self.addEventListener('message', async ({ data }: MessageEvent<ImagesRequest>) => {
  let reply: ImagesReply;
  try {
    reply = await make(data);
  } catch (thrown) {
    reply = { error: toAppError(thrown, 'images').toJSON() };
  }
  self.postMessage(reply);
});
