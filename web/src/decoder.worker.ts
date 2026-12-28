import { type ErrorInfo, toAppError } from '../../shared/errors.ts';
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
export interface RawReply {
  info: string;
  shot: string;
  samples: Uint16Array<ArrayBuffer>;
}
/** `ready` comes first, when the decoder is there and starts to read the file. */
export type Reply = { ready: true } | RawReply | SmallPicture | { error: ErrorInfo };

const reply = (message: Reply, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

self.addEventListener('message', async ({ data }: MessageEvent<Request>) => {
  try {
    await whenLoaded(init({ module_or_path: wasmUrl }), 'decode');
    reply({ ready: true });
    const bytes = new Uint8Array(await data.file.arrayBuffer());
    if (data.longEdge !== undefined) {
      const small = decodeTiff(bytes, data.longEdge);
      const png = small.takePng() as Uint8Array<ArrayBuffer>;
      return reply({ png, width: small.width, height: small.height }, [png.buffer]);
    }
    const raw = decode(bytes);
    const samples = raw.takeSamples() as Uint16Array<ArrayBuffer>;
    reply({ info: raw.info, shot: raw.shot, samples }, [samples.buffer]);
  } catch (thrown) {
    // A crash in the decoder surfaces as a WebAssembly trap, and only damaged
    // files are known to cause one.
    const error: ErrorInfo =
      thrown instanceof WebAssembly.RuntimeError
        ? { code: 'RAW_CORRUPT', stage: 'decode', message: `decoder crashed: ${thrown.message}` }
        : toAppError(thrown, 'decode').toJSON();
    reply({ error });
  }
});
