// Makes the thumbnail and the preview of a photo that is on this device. RAW
// files look like in the editor before any edit. The decoder and the engine
// only load for the first file that needs them.
import { AppError, type ErrorInfo, toAppError } from '../../../shared/errors.ts';
import type { FileKind } from '../../../shared/library.ts';
import { tryDecodeRaw, tryDecodeTiff } from '../decoder.ts';
import { defaultParams } from '../params.ts';
import { whenLoaded } from '../program.ts';
import type { WebEngine } from '../wasm/web-engine.js';

export interface ImagesRequest {
  kind: FileKind;
  file: Blob;
}
export interface Images {
  /** WebP, long edge 400. */
  thumbnail: Blob;
  /** Long edge 2560. */
  preview: Blob;
  /** Width / height. */
  ratio: number;
  /** 0xRRGGBB, the average. */
  color: number;
  /** Of the whole photo, the way it is shown. */
  width: number;
  height: number;
}
/** `ready` comes first, when everything is loaded that this file needs. */
export type ImagesReply = { ready: true } | Images | { error: ErrorInfo };

const THUMBNAIL = 400;
const PREVIEW = 2560;

interface Picture {
  image: ImageBitmap;
  width: number;
  height: number;
}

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
  const raw = await tryDecodeRaw(file, ready);
  if (!raw.ok) throw raw.error;
  const { info, infoJson, samples } = raw.value;
  engine ??= await openEngine(Engine);
  await engine.loadRaw(infoJson, samples, PREVIEW);
  engine.setParams(JSON.stringify(defaultParams()));
  const pixels = await engine.readPixels();
  const { width, height } = pixels;
  const rgba = new Uint8ClampedArray(pixels.rgba8.buffer as ArrayBuffer);
  pixels.free();
  const image = await createImageBitmap(new ImageData(rgba, width, height));
  const { crop, orientation } = info;
  return orientation > 4
    ? { image, width: crop.height, height: crop.width }
    : { image, width: crop.width, height: crop.height };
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

async function open({ kind, file }: ImagesRequest): Promise<Picture> {
  if (kind === 'raw') return develop(file);
  if (kind === 'tiff') {
    const small = await tryDecodeTiff(file, PREVIEW, ready);
    if (!small.ok) throw small.error;
    const { png, width, height } = small.value;
    return { image: await read(new Blob([png], { type: 'image/png' })), width, height };
  }
  ready();
  const image = await read(file);
  return { image, width: image.width, height: image.height };
}

function draw(image: ImageBitmap | OffscreenCanvas, longEdge: number) {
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

function averageOf({ canvas, context }: ReturnType<typeof draw>): number {
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const sum = [0, 0, 0];
  for (let at = 0; at < data.length; at += 4) {
    for (const channel of [0, 1, 2]) sum[channel] = (sum[channel] ?? 0) + (data[at + channel] ?? 0);
  }
  return sum.reduce((color, value) => color * 256 + Math.round(value / (data.length / 4)), 0);
}

async function make(request: ImagesRequest): Promise<Images> {
  const { image, width, height } = await open(request);
  try {
    const preview = draw(image, PREVIEW);
    const thumbnail = draw(preview.canvas, THUMBNAIL);
    return {
      thumbnail: await thumbnail.canvas.convertToBlob({ type: 'image/webp', quality: 0.8 }),
      preview: await toPreview(preview.canvas),
      ratio: width / height,
      color: averageOf(thumbnail),
      width,
      height,
    };
  } finally {
    image.close();
  }
}

/** Browsers that cannot write WebP answer with PNG, which is far too large. */
async function toPreview(canvas: OffscreenCanvas): Promise<Blob> {
  const preview = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
  if (preview.type === 'image/webp') return preview;
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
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
