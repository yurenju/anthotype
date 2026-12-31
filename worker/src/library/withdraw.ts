// Takes back the announcement of a file from Lightroom that cannot come after
// all, so that the library does not show a photo that nobody will ever send.
//
// This is not what erase.ts does. An erased photo must never come back, and
// devices that hear of it throw their copies away. Here, nobody has decided
// anything about the photo: the file may come with the next import, and another
// device may have the last copy of it. So this leaves nothing in `erased_files`
// and `lightroom_photos`, and it only happens when nobody else can be waiting:
//
// - The original has never arrived.
// - `imports` knows the photo from this import, and from no other. Each device
//   that announces a file writes a row there, also for a file that was known
//   before. When its rows are gone (erase.ts, expire.ts), nobody can say it.
// - Nobody has edited the file or put the photo into the trash. From there, it
//   goes away by itself, and must not come back with the next import.
//
// One batch decides and writes, so nothing can come in between. What is left in
// R2 goes after that. If that does not work, the device asks again, and finds
// the row of the photo that is gone.
import type { WithdrawFile, WithdrawnFile } from '../../../shared/lightroom.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { Env } from '../env.ts';
import { forgetInAlbums } from './albums.ts';
import { LAST_CHANGE, nextChange } from './changes.ts';
import { DAY, removeImages } from './erase.ts';
import { invalid } from './failure.ts';
import { tryStorage } from './storage.ts';
import { tryRemove, type UploadRow } from './uploads.ts';
import { isHash, isId, type Unknown } from './validate.ts';

/**
 * `?1` is the hash and `?2` the import. It reads all of `imports`, because there
 * is no index by photo. That is fine, because only few files need this.
 */
const MINE = `
  SELECT photos.id, photos.shot, photos.taken_at,
         EXISTS (SELECT 1 FROM files AS theirs WHERE theirs.photo_id = photos.id
                 AND theirs.hash <> ?1) AS has_others
  FROM files CROSS JOIN photos ON photos.id = files.photo_id
  WHERE files.hash = ?1 AND stored_at IS NULL AND trashed_at IS NULL AND erase_at IS NULL
    AND EXISTS (SELECT 1 FROM imports WHERE import_id = ?2 AND shot = photos.shot
                AND photo_id = photos.id)
    AND NOT EXISTS (SELECT 1 FROM imports WHERE photo_id = photos.id AND import_id <> ?2)
    AND NOT EXISTS (SELECT 1 FROM edits WHERE file = ?1)`;
const WHOLE_PHOTO = `(SELECT id FROM (${MINE}) WHERE NOT has_others)`;

export async function tryWithdraw(env: Env, body: unknown): Promise<Result<WithdrawnFile>> {
  const { hash, importId, photoId } = (body ?? {}) as Unknown<WithdrawFile>;
  if (!isHash(hash) || !isId(importId) || !isId(photoId)) {
    return invalid('Send the hash, the import and the photo.');
  }
  const { DB } = env;
  const run = (sql: string, ...more: unknown[]) => DB.prepare(sql).bind(hash, importId, ...more);
  const results = await DB.batch([
    // What the photo is called, and what is left of its uploads.
    run(MINE),
    run(`SELECT id, r2_id FROM uploads WHERE hash = ?1 AND EXISTS (${MINE})`),
    // The upload may be ending right now, see `removeRows` in erase.ts.
    run(
      `INSERT INTO strays (hash, clean_at) SELECT ?1, ?3 FROM (${MINE}) WHERE true
       ON CONFLICT DO NOTHING`,
      Date.now() + DAY,
    ),
    // Otherwise it would look like a photo that someone has deleted.
    run(`DELETE FROM lightroom_photos WHERE hash = ?1 AND EXISTS (${MINE})`),
    // `monthOf` in shared/photos.ts.
    run(
      `UPDATE months SET photos = photos - 1 WHERE month =
         (SELECT CAST(strftime('%Y%m', floor(taken_at / 1000.0), 'unixepoch') AS INTEGER)
          FROM (${MINE}) WHERE NOT has_others)`,
    ),
    run(forgetInAlbums(WHOLE_PHOTO)),
    run(nextChange(`EXISTS (${MINE})`)),
    // What is left of the photo: its other files, and its pictures. These may be of
    // the file that goes, but they still show the photo.
    run(
      `UPDATE photos SET change = ${LAST_CHANGE},
         name = (SELECT name FROM files WHERE photo_id = photos.id AND hash <> ?1 ORDER BY hash LIMIT 1),
         waiting = (SELECT count(*) FROM files WHERE photo_id = photos.id AND hash <> ?1
                    AND stored_at IS NULL),
         displayable = thumbnail IS NOT NULL OR preview IS NOT NULL OR EXISTS
           (SELECT 1 FROM files WHERE photo_id = photos.id AND hash <> ?1 AND displayable)
       WHERE id = (SELECT id FROM (${MINE}) WHERE has_others)`,
    ),
    // The row stays, so that other devices hear of it. So does `shot`, because the
    // condition needs it.
    run(
      `UPDATE photos SET deleted = 1, name = '', thumbnail = NULL, preview = NULL, color = NULL,
         change = ${LAST_CHANGE} WHERE id = ${WHOLE_PHOTO}`,
    ),
    run(`DELETE FROM files WHERE hash = (SELECT ?1 FROM (${MINE}))`),
    // The condition does not hold anymore, but by now they belong to nothing.
    DB.prepare(
      `DELETE FROM imports WHERE import_id = ?
         AND EXISTS (SELECT 1 FROM photos WHERE id = photo_id AND deleted)`,
    ).bind(importId),
    DB.prepare('SELECT stored_at IS NOT NULL AS stored FROM files WHERE hash = ?').bind(hash),
  ]);
  const rows = <T>(index: number) => (results[index]?.results ?? []) as T[];
  const [left] = rows<{ stored: 0 | 1 }>(results.length - 1);
  if (left) return ok({ state: left.stored ? 'stored' : 'kept' });
  for (const upload of rows<UploadRow>(1)) {
    const removed = await tryRemove(env, upload);
    // The next upload looks for it again.
    if (!removed.ok) console.warn(removed.error);
  }
  // Its id is never used again, so whatever is there belongs to nobody.
  const { results: gone } = await DB.prepare(
    'SELECT id FROM photos WHERE deleted AND id IN (?1, ?2)',
  )
    .bind(photoId, rows<{ id: string }>(0)[0]?.id ?? null)
    .all<{ id: string }>();
  const cleaned = await tryStorage(() =>
    removeImages(
      env.FILES,
      gone.map(({ id }) => id),
    ),
  );
  return cleaned.ok ? ok({ state: 'withdrawn' }) : cleaned;
}
