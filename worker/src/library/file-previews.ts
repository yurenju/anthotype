// How a file looks without any edits, when its photo shows another one. A device
// makes it the first time that someone wants to see the file, and the others use
// it. The library stays as it is.
import type { StoredImage } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { AppContext } from '../app.ts';
import { LAST_CHANGE, nextChange } from './changes.ts';
import { findNames, removePreview } from './edited-pictures.ts';
import { unknownFile } from './failure.ts';
import { LIMITS, removeErased, tryPutImage, tryReadNewImage } from './images.ts';

/** The first one stays, because another device may show it already. */
export async function tryStoreFilePreview(
  c: AppContext,
  file: string,
): Promise<Result<StoredImage>> {
  const { DB, FILES } = c.env;
  const received = tryReadNewImage(c, LIMITS.preview);
  if (!received.ok) return received;
  const names = await findNames(DB, file);
  if (!names) return unknownFile();
  const { photo } = names;
  const stored = await tryPutImage(FILES, 'preview', photo, received.value);
  if (!stored.ok) return stored;
  const isWanted = `hash = ?1 AND photo_id = ?2 AND own_preview IS NULL
    AND EXISTS (SELECT 1 FROM photos WHERE id = ?2 AND erase_at IS NULL)`;
  const [, , , read] = await DB.batch([
    DB.prepare(nextChange(`EXISTS (SELECT 1 FROM files WHERE ${isWanted})`)).bind(file, photo),
    // The list does not mention it, but another device may have the photo open.
    DB.prepare(
      `UPDATE photos SET change = ${LAST_CHANGE}
       WHERE id = ?2 AND EXISTS (SELECT 1 FROM files WHERE ${isWanted})`,
    ).bind(file, photo),
    DB.prepare(`UPDATE files SET own_preview = ?3 WHERE ${isWanted}`).bind(
      file,
      photo,
      stored.value,
    ),
    DB.prepare('SELECT own_preview AS image FROM files WHERE hash = ? AND photo_id = ?').bind(
      file,
      photo,
    ),
  ]);
  const { image } = (read?.results[0] ?? {}) as { image?: string | null };
  const after = await findNames(DB, file);
  // Someone may have imported the file again, and then it belongs to another photo.
  if (!image || after?.photo !== photo) {
    await removeErased(c.env, 'preview', photo, stored.value);
    return unknownFile();
  }
  await removePreview(c.env, after, stored.value);
  return ok({ image });
}
