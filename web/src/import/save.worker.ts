// Copies chosen files to this device and calculates their hashes on the way,
// so a file is only read once. The name of this worker is the one of the folder.
import { AppError, type ErrorInfo, toAppError } from '../../../shared/errors.ts';
import { folderNamed } from '../copies.ts';
import { whenLoaded } from '../program.ts';
import init, { Hasher } from '../wasm/web-hash.js';
import wasmUrl from '../wasm/web-hash_bg.wasm?url';
import { type Metadata, readMetadata, UNKNOWN } from './exif.ts';
import { readPieces } from './pieces.ts';

export interface SaveRequest {
  id: string;
  file: File;
  /** Without it, this only calculates the hash. */
  isKept: boolean;
  /** Nobody has looked into the file yet. Only for one that is kept. */
  needsMetadata?: boolean;
}
export interface Saved {
  hash: string;
  /** When it was asked for. */
  metadata?: Metadata;
}
export type SaveReply = { bytes: number } | Saved | { error: ErrorInfo };

/** Large enough to be fast, and small enough for a phone with a file of 100 MB. */
const PIECE = 4 * 1024 * 1024;

const folder = folderNamed(self.name);

const reply = (message: SaveReply) => self.postMessage(message);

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
    for await (const piece of readPieces(file, PIECE)) {
      hasher.update(piece);
      if (copy && copy.write(piece as Uint8Array<ArrayBuffer>, { at }) !== piece.length) {
        throw new AppError({ code: 'DEVICE_FULL', stage: 'copy', message: 'a write was cut' });
      }
      at += piece.length;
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

/** From the copy, because opening the chosen file again can take a second. */
async function look(id: string): Promise<Metadata> {
  try {
    const handle = await (await folder.open()).getFileHandle(id);
    // The small picture was only for choosing.
    return { ...(await readMetadata(await handle.getFile())), thumbnail: null };
  } catch (thrown) {
    console.warn(thrown);
    return UNKNOWN;
  }
}

self.addEventListener('message', async ({ data }: MessageEvent<SaveRequest>) => {
  try {
    const hash = await save(data);
    reply(data.needsMetadata ? { hash, metadata: await look(data.id) } : { hash });
  } catch (thrown) {
    if (data.isKept) await folder.remove(data.id);
    reply({ error: toDeviceError(thrown).toJSON() });
  }
});
