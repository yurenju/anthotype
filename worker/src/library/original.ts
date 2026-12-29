import { ok, type Result } from '../../../shared/result.ts';
import type { AppContext } from '../app.ts';
import { failure } from './failure.ts';
import { originalKey, tryStorage } from './storage.ts';
import { isHash } from './validate.ts';

/** Old browsers read the first name, all others the second one with every character. */
function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

interface Range {
  offset: number;
  length: number;
}
/** Null: send everything, which is always allowed. */
function readRange(header: string | undefined, size: number): Range | 'outside' | null {
  const [, from, to] = header?.match(/^bytes=(\d*)-(\d*)$/) ?? [];
  if (from === undefined || to === undefined || (!from && !to)) return null;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (from && to && Number(to) < Number(from)) return null;
  if (start >= size) return 'outside';
  return { offset: start, length: end - start + 1 };
}

/** Exactly what was imported, under its old name. */
export async function tryReadOriginal(c: AppContext, hash: string): Promise<Result<Response>> {
  const file = isHash(hash)
    ? await c.env.DB.prepare(
        `SELECT files.name, size FROM files JOIN photos ON photos.id = photo_id
         WHERE hash = ? AND stored_at IS NOT NULL AND erase_at IS NULL`,
      )
        .bind(hash)
        .first<{ name: string; size: number }>()
    : null;
  if (!file) return failure('NOT_FOUND', 'There is no such original.');
  const etag = `"${hash}"`;
  const headers = new Headers({
    // Never shown as a page, whatever is inside.
    'content-type': 'application/octet-stream',
    'content-disposition': attachment(file.name),
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    etag,
  });
  const condition = c.req.header('if-range');
  const range =
    condition === undefined || condition === etag
      ? readRange(c.req.header('range'), file.size)
      : null;
  if (range === 'outside') {
    headers.set('content-range', `bytes */${file.size}`);
    return ok(new Response(null, { status: 416, headers }));
  }
  headers.set('content-length', String(range?.length ?? file.size));
  if (range) {
    const end = range.offset + range.length - 1;
    headers.set('content-range', `bytes ${range.offset}-${end}/${file.size}`);
  }
  const status = range ? 206 : 200;
  if (c.req.method === 'HEAD') return ok(new Response(null, { status, headers }));
  const read = await tryStorage(() =>
    c.env.FILES.get(originalKey(hash), range ? { range } : undefined),
  );
  if (!read.ok) return read;
  if (!read.value) return failure('STORAGE_FAILED', 'The original is missing.');
  return ok(new Response(read.value.body, { status, headers }));
}
