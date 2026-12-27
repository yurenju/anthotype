// Thumbnails and previews. Devices make them, the Worker only keeps them.
import {
  isRatio,
  MAX_PREVIEW_SIZE,
  MAX_THUMBNAIL_SIZE,
  type StoredImage,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { AppContext } from '../app.ts';
import { LAST_CHANGE, nextChange } from './changes.ts';
import { failure, invalid } from './failure.ts';
import { imageKey, type ImageKind, tryStorage } from './storage.ts';
import { isHash, isId, toThousandths } from './validate.ts';

const LIMITS = {
  thumbnail: { types: ['image/webp'], size: MAX_THUMBNAIL_SIZE },
  preview: { types: ['image/webp', 'image/jpeg'], size: MAX_PREVIEW_SIZE },
} as const satisfies Record<ImageKind, object>;

const noPhoto = () => failure('NOT_FOUND', 'There is no such photo.');

export async function tryStoreImage(
  c: AppContext,
  kind: ImageKind,
  photoId: string,
): Promise<Result<StoredImage>> {
  const { DB, FILES } = c.env;
  const hash = c.req.query('hash');
  const contentType = c.req.header('content-type') ?? '';
  const size = Number(c.req.header('content-length') ?? Number.NaN);
  const { body } = c.req.raw;
  const { types, size: maxSize } = LIMITS[kind];
  if (!isId(photoId)) return noPhoto();
  if (!isHash(hash)) return invalid('There is no hash.');
  if (!body || !(size > 0)) return invalid('There is no image.');
  if (!types.some((type) => type === contentType)) return invalid('This type is not allowed.');
  if (size > maxSize) return failure('REQUEST_TOO_LARGE', 'The image is too large.');
  const ratio = Number(c.req.query('ratio'));
  const color = Number(c.req.query('color') ?? Number.NaN);
  if (kind === 'thumbnail') {
    if (!isRatio(ratio)) return invalid('There is no ratio.');
    if (!Number.isInteger(color) || color < 0 || color > 0xffffff)
      return invalid('There is no color.');
  }

  const photo = await DB.prepare('SELECT 1 FROM photos WHERE id = ? AND deleted = 0')
    .bind(photoId)
    .first();
  if (!photo) return noPhoto();
  const image = hash.slice(0, 8);
  const stored = await tryStorage(() =>
    FILES.put(imageKey(kind, photoId, image), body, {
      sha256: hash,
      httpMetadata: { contentType },
    }),
  );
  if (!stored.ok) return stored;
  if (kind === 'preview') {
    // The list does not mention it, but another device may have the photo open.
    const differs = 'id = ?1 AND deleted = 0 AND preview IS NOT ?2';
    await DB.batch([
      DB.prepare(nextChange(`EXISTS (SELECT 1 FROM photos WHERE ${differs})`)).bind(photoId, image),
      DB.prepare(`UPDATE photos SET preview = ?2, change = ${LAST_CHANGE} WHERE ${differs}`).bind(
        photoId,
        image,
      ),
    ]);
  } else {
    const differs = `id = ?1 AND deleted = 0
      AND (thumbnail IS NOT ?2 OR ratio IS NOT ?3 OR color IS NOT ?4)`;
    const values = [photoId, image, toThousandths(ratio), color];
    await DB.batch([
      DB.prepare(nextChange(`EXISTS (SELECT 1 FROM photos WHERE ${differs})`)).bind(...values),
      DB.prepare(
        `UPDATE photos SET thumbnail = ?2, ratio = ?3, color = ?4, change = ${LAST_CHANGE}
         WHERE ${differs}`,
      ).bind(...values),
    ]);
  }
  return ok({ image });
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
