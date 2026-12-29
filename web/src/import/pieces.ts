// Reads a whole file. It is only opened once, because Android takes up to a
// second each time, see START in exif.ts.
import { AppError } from '../../../shared/errors.ts';

const unreadable = (message: string) =>
  new AppError({ code: 'FILE_UNREADABLE', stage: 'copy', message });

/**
 * All pieces have `size` bytes, only the last one may have less. Each one is
 * gone when the next one is asked for, because they share their memory.
 */
export async function* readPieces(file: Blob, size: number): AsyncGenerator<Uint8Array> {
  const piece = new Uint8Array(Math.min(size, file.size));
  const stream = file.stream().getReader();
  let filled = 0;
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read().catch((thrown) => {
        throw unreadable(String(thrown));
      });
      if (done) break;
      total += value.length;
      if (total > file.size) break;
      for (let at = 0; at < value.length;) {
        const part = value.subarray(at, at + piece.length - filled);
        piece.set(part, filled);
        at += part.length;
        filled += part.length;
        if (filled < piece.length) continue;
        yield piece;
        filled = 0;
      }
    }
    if (total !== file.size) throw unreadable('the file has changed');
    if (filled > 0) yield piece.subarray(0, filled);
  } finally {
    // After an error or a full disk, nobody needs the rest.
    stream.cancel().catch(() => {});
  }
}
