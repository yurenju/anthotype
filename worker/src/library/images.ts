// Thumbnails and previews. Devices make them, the Worker only keeps them.
import {
  isRatio,
  MAX_PREVIEW_SIZE,
  MAX_THUMBNAIL_SIZE,
  type StoredImage,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { AppContext } from '../app.ts';
import type { Env } from '../env.ts';
import { LAST_CHANGE, nextChange } from './changes.ts';
import { erased, failure, invalid } from './failure.ts';
import { imageKey, type ImageKind, tryStorage } from './storage.ts';
import { isHash, isId, toThousandths } from './validate.ts';

export const LIMITS = {
  thumbnail: { types: ['image/webp'], size: MAX_THUMBNAIL_SIZE },
  preview: { types: ['image/webp', 'image/jpeg'], size: MAX_PREVIEW_SIZE },
} satisfies Record<ImageKind, Limits>;

interface Limits {
  types: string[];
  size: number;
}
/** What a request brings, as far as that can be said before it is read. */
interface NewImage {
  hash: string;
  body: ReadableStream;
  contentType: string;
}

/** An image that arrived while its photo was being erased. */
export async function removeErased(
  { FILES }: Env,
  kind: ImageKind,
  photoId: string,
  name: string,
): Promise<void> {
  const removed = await tryStorage(() => FILES.delete(imageKey(kind, photoId, name)));
  if (!removed.ok) console.warn(removed.error);
}

const noPhoto = () => failure('NOT_FOUND', 'There is no such photo.');

/** `ratio` and `color`, which come with a thumbnail. */
export function tryReadShape(c: AppContext): Result<{ ratio: number; color: number }> {
  const ratio = Number(c.req.query('ratio'));
  const color = Number(c.req.query('color') ?? Number.NaN);
  if (!isRatio(ratio)) return invalid('There is no ratio.');
  if (!Number.isInteger(color) || color < 0 || color > 0xffffff)
    return invalid('There is no color.');
  return ok({ ratio, color });
}

export function tryReadNewImage(c: AppContext, { types, size: maxSize }: Limits): Result<NewImage> {
  const hash = c.req.query('hash');
  const contentType = c.req.header('content-type') ?? '';
  const size = Number(c.req.header('content-length') ?? Number.NaN);
  const { body } = c.req.raw;
  if (!isHash(hash)) return invalid('There is no hash.');
  if (!body || !(size > 0)) return invalid('There is no image.');
  if (!types.some((type) => type === contentType)) return invalid('This type is not allowed.');
  if (size > maxSize) return failure('REQUEST_TOO_LARGE', 'The image is too large.');
  return ok({ hash, body, contentType });
}

/** Resolves to its name. R2 refuses it when the content has another hash. */
export async function tryPutImage(
  FILES: R2Bucket,
  kind: ImageKind,
  photoId: string,
  { hash, body, contentType }: NewImage,
): Promise<Result<string>> {
  const name = hash.slice(0, 8);
  const stored = await tryStorage(() =>
    FILES.put(imageKey(kind, photoId, name), body, {
      sha256: hash,
      httpMetadata: { contentType },
    }),
  );
  return stored.ok ? ok(name) : stored;
}

export async function tryStoreImage(
  c: AppContext,
  kind: ImageKind,
  photoId: string,
): Promise<Result<StoredImage>> {
  const { DB, FILES } = c.env;
  if (!isId(photoId)) return noPhoto();
  const received = tryReadNewImage(c, LIMITS[kind]);
  if (!received.ok) return received;
  const shape = kind === 'thumbnail' ? tryReadShape(c) : null;
  if (shape && !shape.ok) return shape;

  // Also for a photo in the trash: it may come back.
  const find = async () =>
    DB.prepare('SELECT deleted OR erase_at IS NOT NULL AS is_erased FROM photos WHERE id = ?')
      .bind(photoId)
      .first<{ is_erased: 0 | 1 }>();
  const photo = await find();
  if (!photo) return noPhoto();
  if (photo.is_erased) return erased();
  const stored = await tryPutImage(FILES, kind, photoId, received.value);
  if (!stored.ok) return stored;
  const image = stored.value;
  const file = c.req.query('file') ?? null;
  if (!shape) {
    // The list does not mention it, but another device may have the photo open.
    const isNew = 'hash = ?3 AND photo_id = ?1 AND own_preview IS NOT ?2';
    const differs = `id = ?1 AND deleted = 0
      AND (preview IS NOT ?2 OR EXISTS (SELECT 1 FROM files WHERE ${isNew}))`;
    const values = [photoId, image, file];
    await DB.batch([
      DB.prepare(nextChange(`EXISTS (SELECT 1 FROM photos WHERE ${differs})`)).bind(...values),
      DB.prepare(`UPDATE photos SET preview = ?2, change = ${LAST_CHANGE} WHERE ${differs}`).bind(
        ...values,
      ),
      // Another file keeps the one that it had, for whoever wants to see that file.
      DB.prepare(`UPDATE files SET own_preview = ?2 WHERE ${isNew}`).bind(...values),
    ]);
  } else {
    const differs = `id = ?1 AND deleted = 0
      AND (thumbnail IS NOT ?2 OR ratio IS NOT ?3 OR color IS NOT ?4)`;
    const { ratio, color } = shape.value;
    const values = [photoId, image, toThousandths(ratio), color];
    await DB.batch([
      DB.prepare(nextChange(`EXISTS (SELECT 1 FROM photos WHERE ${differs})`)).bind(...values),
      DB.prepare(
        `UPDATE photos SET thumbnail = ?2, ratio = ?3, color = ?4, change = ${LAST_CHANGE}
         WHERE ${differs}`,
      ).bind(...values),
    ]);
  }
  if (!(await find())?.is_erased) return ok({ image });
  await removeErased(c.env, kind, photoId, image);
  return erased();
}

/** No query but the one of the login, because the library shows many at once. */
export async function tryReadImage(
  c: AppContext,
  kind: ImageKind,
  photoId: string,
  name: string,
): Promise<Result<Response>> {
  if (!isId(photoId) || !/^[0-9a-f]{8}$/.test(name)) return failure('NOT_FOUND', 'No such image.');
  const read = await tryStorage(() => c.env.FILES.get(imageKey(kind, photoId, name)));
  if (!read.ok) return read;
  if (!read.value) return failure('NOT_FOUND', 'No such image.');
  return ok(
    new Response(read.value.body, {
      headers: {
        'content-type': read.value.httpMetadata?.contentType ?? 'application/octet-stream',
        'content-length': String(read.value.size),
        'x-content-type-options': 'nosniff',
        // `private`: only the browser that is logged in may keep it, never
        // Cloudflare or another cache on the way.
        'cache-control': 'private, max-age=31536000, immutable',
      },
    }),
  );
}
