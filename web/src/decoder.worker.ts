import { type ErrorInfo, toAppError } from '../../shared/errors.ts';
import init, { decode } from './wasm/web-decoder.js';
import wasmUrl from './wasm/web-decoder_bg.wasm?url';

export type Reply = { info: string; samples: Uint16Array<ArrayBuffer> } | { error: ErrorInfo };

const reply = (message: Reply, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

self.addEventListener('message', async ({ data: file }: MessageEvent<Blob>) => {
  try {
    await init({ module_or_path: wasmUrl });
    const raw = decode(new Uint8Array(await file.arrayBuffer()));
    const samples = raw.takeSamples() as Uint16Array<ArrayBuffer>;
    reply({ info: raw.info, samples }, [samples.buffer]);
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
