import { type ErrorInfo, toAppError } from '../../shared/errors.ts';
import type { Samples } from './decoder.ts';
import type { PhotoKind } from './params.ts';
import { whenLoaded } from './program.ts';
import init, { decode, decodeTiff } from './wasm/web-decoder.js';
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

const isJpeg = (file: Uint8Array) => file[0] === 0xff && file[1] === 0xd8;

self.addEventListener('message', async ({ data }: MessageEvent<Request>) => {
  let bytes = new Uint8Array();
  try {
    await whenLoaded(init({ module_or_path: wasmUrl }), 'decode');
    reply({ ready: true });
    bytes = new Uint8Array(await data.file.arrayBuffer());
    if (data.longEdge !== undefined) {
      const small = decodeTiff(bytes, data.longEdge);
      const png = small.takePng() as Uint8Array<ArrayBuffer>;
      return reply({ png, width: small.width, height: small.height }, [png.buffer]);
    }
    const photo = decode(bytes);
    const samples = photo.takeSamples() as Samples;
    const { info, shot } = photo;
    reply({ kind: photo.kind as PhotoKind, info, shot, samples }, [samples.buffer]);
  } catch (thrown) {
    // A crash in the decoder surfaces as a WebAssembly trap, and only damaged
    // files are known to cause one.
    const error: ErrorInfo =
      thrown instanceof WebAssembly.RuntimeError
        ? {
            code: isJpeg(bytes) ? 'IMAGE_CORRUPT' : 'RAW_CORRUPT',
            stage: 'decode',
            message: `decoder crashed: ${thrown.message}`,
          }
        : toAppError(thrown, 'decode').toJSON();
    reply({ error });
  }
});
