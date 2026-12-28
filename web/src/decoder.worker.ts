import { AppError, type ErrorInfo, toAppError } from '../../shared/errors.ts';
import { decodeAvif } from './avif.ts';
import type { Samples } from './decoder.ts';
import type { PhotoKind } from './params.ts';
import { whenLoaded } from './program.ts';
import init, { decode, decodeTiff, formatName, readAvif } from './wasm/web-decoder.js';
import wasmUrl from './wasm/web-decoder_bg.wasm?url';

/** `longEdge`: it is a TIFF, and should become a picture that is at most this large. */
export type Request = { file: Blob; longEdge?: number };
export interface SmallPicture {
  png: Uint8Array<ArrayBuffer>;
  /** Of the whole picture. */
  width: number;
  height: number;
}
export interface PhotoReply {
  kind: PhotoKind;
  info: string;
  shot: string;
  samples: Samples;
}
/** `ready` comes first, when the decoder is there and starts to read the file. */
export type Reply = { ready: true } | PhotoReply | SmallPicture | { error: ErrorInfo };

const reply = (message: Reply, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

/**
 * The page has the file twice while it is decoded, next to the picture of up to 400
 * MB. This is what such a picture takes with transparency and 16 bits, with room
 * for a profile and the like. No camera makes files this large.
 */
const MAX_FILE = 600_000_000;

async function openAvif(file: Uint8Array<ArrayBuffer>): Promise<PhotoReply> {
  const details = readAvif(file);
  const { width, height, isP3, samples } = await decodeAvif(file);
  return { kind: 'image', info: details.info(width, height, isP3), shot: details.shot, samples };
}

async function openPhoto(file: Blob, setFormat: (name?: string) => void): Promise<PhotoReply> {
  if (file.size > MAX_FILE) {
    const message = `the file has ${file.size} bytes, and at most ${MAX_FILE} fit`;
    throw new AppError({ code: 'IMAGE_TOO_LARGE', stage: 'decode', message });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = formatName(bytes.subarray(0, 4096));
  setFormat(format);
  if (format === 'AVIF') return openAvif(bytes);
  const photo = decode(bytes);
  // Makes room for the copy of the samples right now. Older browsers do it later.
  bytes.buffer.transfer?.(0);
  const samples = photo.takeSamples() as Samples;
  return { kind: photo.kind as PhotoKind, info: photo.info, shot: photo.shot, samples };
}

self.addEventListener('message', async ({ data }: MessageEvent<Request>) => {
  let format: string | undefined;
  try {
    await whenLoaded(init({ module_or_path: wasmUrl }), 'decode');
    reply({ ready: true });
    if (data.longEdge !== undefined) {
      const bytes = new Uint8Array(await data.file.arrayBuffer());
      const small = decodeTiff(bytes, data.longEdge);
      const png = small.takePng() as Uint8Array<ArrayBuffer>;
      return reply({ png, width: small.width, height: small.height }, [png.buffer]);
    }
    const photo = await openPhoto(data.file, (name) => {
      format = name;
    });
    reply(photo, [photo.samples.buffer]);
  } catch (thrown) {
    // A crash in the decoder surfaces as a WebAssembly trap, and only damaged
    // files are known to cause one.
    const error: ErrorInfo =
      thrown instanceof WebAssembly.RuntimeError
        ? {
            code: format ? 'IMAGE_CORRUPT' : 'RAW_CORRUPT',
            stage: 'decode',
            message: `decoder crashed: ${thrown.message}`,
          }
        : toAppError(thrown, 'decode').toJSON();
    reply({ error });
  }
});
