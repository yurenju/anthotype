// Copies chosen files to this device and calculates their hashes on the way,
// so a file is only read once. The name of this worker is the one of the folder.
import { AppError, type ErrorInfo, toAppError } from '../../../shared/errors.ts';
import { edited, uploads } from '../copies.ts';
import { whenLoaded } from '../program.ts';
import init, { Hasher } from '../wasm/web-hash.js';
import wasmUrl from '../wasm/web-hash_bg.wasm?url';

export interface SaveRequest {
  id: string;
  file: File;
  /** Without it, this only calculates the hash. */
  isKept: boolean;
}
export type SaveReply = { bytes: number } | { hash: string } | { error: ErrorInfo };

/** Large enough to be fast, and small enough for a phone with a file of 100 MB. */
const PIECE = 4 * 1024 * 1024;

const folder = self.name === edited.name ? edited : uploads;

const reply = (message: SaveReply) => self.postMessage(message);

async function readPiece(file: File, start: number): Promise<Uint8Array<ArrayBuffer>> {
  const end = Math.min(file.size, start + PIECE);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
  } catch (thrown) {
    throw new AppError({ code: 'FILE_UNREADABLE', stage: 'copy', message: String(thrown) });
  }
  if (bytes.length === end - start) return bytes;
  throw new AppError({ code: 'FILE_UNREADABLE', stage: 'copy', message: 'the file has changed' });
}

function toDeviceError(thrown: unknown): AppError {
  if (!(thrown instanceof DOMException)) return toAppError(thrown, 'copy');
  const code = thrown.name === 'QuotaExceededError' ? 'DEVICE_FULL' : 'DEVICE_STORAGE_FAILED';
  return new AppError({ code, stage: 'copy', message: String(thrown) });
}

const loaded = whenLoaded(init({ module_or_path: wasmUrl }), 'copy');
// Its error counts when it is awaited.
loaded.catch(() => {});

async function create(id: string): Promise<FileSystemSyncAccessHandle> {
  const handle = await (await folder.open()).getFileHandle(id, { create: true });
  return handle.createSyncAccessHandle();
}

/** When it returns, the whole file is on the disk. */
async function save({ id, file, isKept }: SaveRequest): Promise<string> {
  await loaded;
  const hasher = new Hasher();
  const copy = isKept ? await create(id) : null;
  try {
    let at = 0;
    let next: Promise<Uint8Array<ArrayBuffer>> | null = file.size > 0 ? readPiece(file, 0) : null;
    while (next) {
      const piece: Uint8Array<ArrayBuffer> = await next;
      const after = at + piece.length;
      // Reads ahead while this piece is hashed and written.
      next = after < file.size ? readPiece(file, after) : null;
      // Its error counts when it is awaited.
      next?.catch(() => {});
      hasher.update(piece);
      if (copy && copy.write(piece, { at }) !== piece.length) {
        throw new AppError({ code: 'DEVICE_FULL', stage: 'copy', message: 'a write was cut' });
      }
      at = after;
      reply({ bytes: piece.length });
    }
    copy?.flush();
    if (copy && copy.getSize() !== file.size) {
      throw new AppError({ code: 'DEVICE_STORAGE_FAILED', stage: 'copy', message: 'wrong size' });
    }
    return hasher.finish();
  } finally {
    copy?.close();
    hasher.free();
  }
}

self.addEventListener('message', async ({ data }: MessageEvent<SaveRequest>) => {
  try {
    reply({ hash: await save(data) });
  } catch (thrown) {
    if (data.isKept) await folder.remove(data.id);
    reply({ error: toDeviceError(thrown).toJSON() });
  }
});
