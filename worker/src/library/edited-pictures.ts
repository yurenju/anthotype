// How photos look after their edits. Devices make these images after the steps,
// see shared/edits.ts. They have their own columns, so that the images of the
// original are still there when someone goes back to it.
import { isStepId } from '../../../shared/edits.ts';
import type { StoredImage } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { AppContext } from '../app.ts';
import type { Env } from '../env.ts';
import { LAST_CHANGE, nextChange } from './changes.ts';
import { failure, invalid, unknownFile } from './failure.ts';
import { LIMITS, removeErased, tryPutImage, tryReadNewImage, tryReadShape } from './images.ts';
import { imageKey, tryStorage } from './storage.ts';
import { isHash, toThousandths } from './validate.ts';

const TYPES = LIMITS.preview.types;

interface Names {
  photo: string;
  /** Of the original. */
  preview: string | null;
  edited_preview: string | null;
}

/** Null when the library does not know the file. */
async function find(DB: D1Database, hash: string): Promise<Names | null> {
  if (!isHash(hash)) return null;
  return DB.prepare(
    `SELECT photos.id AS photo, preview, edited_preview
     FROM files JOIN photos ON photos.id = files.photo_id
       LEFT JOIN edits ON edits.photo_id = photos.id
     WHERE hash = ? AND erase_at IS NULL`,
  )
    .bind(hash)
    .first<Names>();
}

/**
 * Previews are large, and someone may make many of them, so those that nobody
 * shows go away. A device that still wants one asks for the photo again. The
 * thumbnails stay: lists on other devices may still name them.
 */
async function removePreview(
  { FILES }: Env,
  { photo, preview, edited_preview }: Names,
  name: string,
): Promise<void> {
  // The same content has the same name.
  if (name === preview || name === edited_preview) return;
  const removed = await tryStorage(() => FILES.delete(imageKey('preview', photo, name)));
  if (!removed.ok) console.warn(removed.error);
}

/** Nobody sees it before the thumbnail names it. */
export async function tryStoreEditedPreview(
  c: AppContext,
  file: string,
): Promise<Result<StoredImage>> {
  const received = tryReadNewImage(c, LIMITS.preview);
  if (!received.ok) return received;
  const names = await find(c.env.DB, file);
  if (!names) return unknownFile();
  const stored = await tryPutImage(c.env.FILES, 'preview', names.photo, received.value);
  if (!stored.ok) return stored;
  if (await find(c.env.DB, file)) return ok({ image: stored.value });
  await removeErased(c.env, 'preview', names.photo, stored.value);
  return unknownFile();
}

interface Pictures {
  thumbnail: string | null;
  preview: string | null;
  ratio: number | null;
  color: number | null;
}
const NONE: Pictures = { thumbnail: null, preview: null, ratio: null, color: null };

/** Both images change at once, and only while `step` is the current one. */
async function tryShow(
  c: AppContext,
  file: string,
  { photo }: Names,
  step: string,
  { thumbnail, preview, ratio, color }: Pictures,
): Promise<Result<object>> {
  const { DB } = c.env;
  const isCurrent = `EXISTS (SELECT 1 FROM edits JOIN edit_steps USING (photo_id)
    WHERE photo_id = ?1 AND edit_steps.id = ?2 AND position = current)`;
  const [before, , , shown] = await DB.batch([
    // What was there until now, also when another device was faster.
    DB.prepare('SELECT edited_preview FROM edits WHERE photo_id = ?').bind(photo),
    DB.prepare(nextChange(isCurrent)).bind(photo, step),
    DB.prepare(`UPDATE photos SET change = ${LAST_CHANGE} WHERE id = ?1 AND ${isCurrent}`).bind(
      photo,
      step,
    ),
    DB.prepare(
      `UPDATE edits SET pictured = ?2, edited_thumbnail = ?3, edited_preview = ?4,
         edited_ratio = ?5, edited_color = ?6 WHERE photo_id = ?1 AND ${isCurrent}`,
    ).bind(photo, step, thumbnail, preview, ratio, color),
  ]);
  const isShown = (shown?.meta.changes ?? 0) > 0;
  const last = (before?.results[0] as Pick<Names, 'edited_preview'> | undefined)?.edited_preview;
  const unused = isShown ? last : preview;
  const names = await find(DB, file);
  if (names && unused) await removePreview(c.env, names, unused);
  // The photo was erased in the meantime, so nobody else removes these.
  if (!names && thumbnail) await removeErased(c.env, 'thumbnail', photo, thumbnail);
  if (!names && preview) await removeErased(c.env, 'preview', photo, preview);
  return isShown ? ok({}) : failure('EDITS_CONFLICT', 'This is not the current step.');
}

export async function tryShowEdits(c: AppContext, file: string): Promise<Result<object>> {
  const { step, preview = '' } = c.req.query();
  if (!isStepId(step)) return invalid('There is no step.');
  if (!/^[0-9a-f]{8}$/.test(preview)) return invalid('There is no preview.');
  // Safari cannot write WebP, and without a thumbnail nobody would see the edits.
  const received = tryReadNewImage(c, { ...LIMITS.thumbnail, types: TYPES });
  if (!received.ok) return received;
  const shape = tryReadShape(c);
  if (!shape.ok) return shape;
  const names = await find(c.env.DB, file);
  if (!names) return unknownFile();
  const stored = await tryPutImage(c.env.FILES, 'thumbnail', names.photo, received.value);
  if (!stored.ok) return stored;
  const { ratio, color } = shape.value;
  const pictures = { thumbnail: stored.value, preview, ratio: toThousandths(ratio), color };
  return tryShow(c, file, names, step, pictures);
}

/** The step looks like the original, for example after a reset. */
export async function tryShowOriginal(c: AppContext, file: string): Promise<Result<object>> {
  const { step } = c.req.query();
  if (!isStepId(step)) return invalid('There is no step.');
  const names = await find(c.env.DB, file);
  return names ? tryShow(c, file, names, step, NONE) : unknownFile();
}
