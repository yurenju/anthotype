// Deletes photos for good. Between the first and the last step the request may
// stop at any point, so each step can be done again:
//
// 1. `erase_at` is set, in one statement and only for photos in the trash. A
//    return that arrives at the same time comes before it or finds nothing.
// 2. The files leave R2: originals, unfinished uploads, and every thumbnail and
//    preview that the photo ever had. The names of old ones are not written
//    down anywhere, so its folders are listed.
// 3. Its rows go away, and `deleted` is set. Until then, step 2 is done again.
//
// An original is named after its content, so another photo may get a file with
// the same name later. Deleting it must never hit that one:
//
// - As long as a row of the file is there, no other photo can have it. Until
//   step 3, `add.ts` answers DATABASE_BUSY.
// - Only one request deletes the files of a photo: the one that has moved
//   `erase_at` into the future. If it stops, another one takes over after
//   LEASE. So it does not begin to delete anymore once half of that is over,
//   and step 3 only happens while `erase_at` is still what it wrote.
// - A photo that cannot be erased must not keep the others here. Whoever takes
//   some over gives half of them a slightly later time. So if it stops, however
//   it stops, the next ones try the two halves on their own, and in the end the
//   broken one is alone. It then waits behind all others.
// - An original that is stored while its photo is being erased is a stray. The
//   same rules hold for it, see `strays` in the migrations.
//
// Folders of images belong to the id of a photo, which is never used again.
//
// Whose time in the trash is over is found in expire.ts.
//
// The free plan allows 50 queries, 1,000 calls to R2 and 10 ms for each request.
import {
  type ErasedPhotos,
  type ErasePhotos,
  type ErasingPhotos,
  MAX_PHOTOS_PER_UPDATE,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { Env } from '../env.ts';
import { forgetInAlbums } from './albums.ts';
import { LAST_CHANGE, TAKE_CHANGES } from './changes.ts';
import { invalid } from './failure.ts';
import { imageFolder, originalKey, tryStorage, uploadKey } from './storage.ts';
import { IS_IN_TRASH } from './trash.ts';
import { isId, type Unknown } from './validate.ts';

const MINUTE = 60_000;
export const LEASE = 4 * MINUTE;
export const DAY = 24 * 60 * MINUTE;
/** Each one lists two folders, and a photo may have several files. */
export const PHOTOS_AT_ONCE = 20;
/** What one call to R2 lists or deletes. */
const MAX_KEYS = 1000;
/** For someone who has edited a photo tens of thousands of times. The next request goes on. */
const MAX_LISTS = 200;

/**
 * Step 1, for the photos that `chosen` selects from those in the trash, each
 * with a `number` that begins at 1. `?1` is now. Put TAKE_CHANGES after it.
 * The new number of the photo makes `add.ts` read again, and other devices hear of it.
 */
export const markErased = (chosen: string) =>
  `UPDATE photos SET erase_at = ?1, change = ${LAST_CHANGE} + new.number
   FROM (${chosen}) AS new WHERE photos.id = new.id`;

export async function tryBeginErasing(
  DB: D1Database,
  body: unknown,
): Promise<Result<ErasingPhotos>> {
  const { photos } = (body ?? {}) as Unknown<ErasePhotos>;
  if (!Array.isArray(photos) || photos.length > MAX_PHOTOS_PER_UPDATE || !photos.every(isId)) {
    return invalid(`Send up to ${MAX_PHOTOS_PER_UPDATE} ids of photos.`);
  }
  const ids = JSON.stringify([...new Set(photos)]);
  const results = await DB.batch([
    DB.prepare(
      markErased(
        `SELECT photos.id, row_number() OVER (ORDER BY key) AS number
         FROM json_each(?2) CROSS JOIN photos ON photos.id = value WHERE ${IS_IN_TRASH}`,
      ),
    ).bind(Date.now(), ids),
    DB.prepare(TAKE_CHANGES),
    // Here and not at the end, because it reads the whole table: there it would
    // do so for every few photos.
    DB.prepare(
      `DELETE FROM imports WHERE photo_id IN
         (SELECT photos.id FROM json_each(?) CROSS JOIN photos ON photos.id = value
          WHERE erase_at IS NOT NULL)`,
    ).bind(ids),
    // Being erased or gone already is what was asked for.
    DB.prepare(
      `SELECT value AS id FROM json_each(?) WHERE NOT EXISTS (
         SELECT 1 FROM photos WHERE photos.id = value AND (erase_at IS NOT NULL OR deleted))`,
    ).bind(ids),
  ]);
  const refused = (results[3]?.results ?? []) as { id: string }[];
  return ok({ refused: refused.map(({ id }) => id) });
}

/** Everything with this beginning. Null when there is too much for one request. */
async function listFolder(FILES: R2Bucket, prefix: string, budget: { lists: number }) {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    if (budget.lists-- <= 0) return { keys, isComplete: false };
    const page = await FILES.list({ prefix, limit: MAX_KEYS, ...(cursor && { cursor }) });
    keys.push(...page.objects.map(({ key }) => key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { keys, isComplete: true };
}

async function deleteAll(FILES: R2Bucket, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += MAX_KEYS) await FILES.delete(keys.slice(i, i + MAX_KEYS));
}

/** Every picture of photos that are gone. They have few, because nobody has edited them. */
export async function removeImages(FILES: R2Bucket, photos: string[]): Promise<void> {
  const budget = { lists: MAX_LISTS };
  for (const id of photos) {
    for (const kind of ['thumbnail', 'preview'] as const) {
      await deleteAll(FILES, (await listFolder(FILES, imageFolder(kind, id), budget)).keys);
    }
  }
}

interface UploadRow {
  id: string;
  r2_id: string;
}

/** Step 2. Whether all of it is gone. */
async function tryDeleteFiles(
  { DB, FILES }: Env,
  photos: string[],
  lease: number,
): Promise<Result<boolean>> {
  const ids = JSON.stringify(photos);
  const [files, uploads] = await DB.batch([
    DB.prepare(`SELECT hash FROM files WHERE photo_id IN (SELECT value FROM json_each(?))`).bind(
      ids,
    ),
    DB.prepare(
      `SELECT id, r2_id FROM uploads WHERE hash IN
         (SELECT hash FROM files WHERE photo_id IN (SELECT value FROM json_each(?)))`,
    ).bind(ids),
  ]);
  const open = (uploads?.results ?? []) as UploadRow[];
  for (const { id, r2_id } of open) {
    const aborted = await tryStorage(() =>
      FILES.resumeMultipartUpload(uploadKey(id), r2_id).abort(),
    );
    if (!aborted.ok && aborted.error.code !== 'UPLOAD_GONE') return aborted;
  }
  return tryStorage(async () => {
    const budget = { lists: MAX_LISTS };
    const folders = await Promise.all(
      photos
        .flatMap((id) => [imageFolder('thumbnail', id), imageFolder('preview', id)])
        .map((prefix) => listFolder(FILES, prefix, budget)),
    );
    // Someone else may take over later, and then a new photo may have this file.
    if (Date.now() > lease - LEASE / 2) return false;
    await deleteAll(FILES, [
      ...((files?.results ?? []) as { hash: string }[]).map(({ hash }) => originalKey(hash)),
      ...open.map(({ id }) => uploadKey(id)),
      ...folders.flatMap(({ keys }) => keys),
    ]);
    return folders.every(({ isComplete }) => isComplete);
  });
}

/** `?2` is the lease. Half of the photos have a slightly later one, see above. */
const IS_MINE = 'erase_at IN (?2, ?2 + 1) AND id IN (SELECT value FROM json_each(?1))';

/** Step 3. Nothing happens to photos that someone else has taken over. */
async function removeRows(DB: D1Database, photos: string[], lease: number): Promise<number> {
  const mine = `(SELECT id FROM photos WHERE ${IS_MINE})`;
  const values = [JSON.stringify(photos), lease] as const;
  const run = (sql: string, ...more: unknown[]) => DB.prepare(sql).bind(...values, ...more);
  const results = await DB.batch([
    // Its upload may be ending right now, on a device that then goes away.
    run(
      `INSERT INTO strays (hash, clean_at)
       SELECT hash, ?3 FROM files WHERE photo_id IN ${mine} AND stored_at IS NULL
       ON CONFLICT DO NOTHING`,
      Date.now() + DAY,
    ),
    // For devices that still have it, see `CheckedFiles`.
    run(
      `INSERT INTO erased_files (hash) SELECT hash FROM files WHERE photo_id IN ${mine}
       ON CONFLICT DO NOTHING`,
    ),
    run(`DELETE FROM uploads WHERE hash IN (SELECT hash FROM files WHERE photo_id IN ${mine})`),
    run(`DELETE FROM edits WHERE photo_id IN ${mine}`),
    run(`DELETE FROM files WHERE photo_id IN ${mine}`),
    run(forgetInAlbums(mine)),
    run(
      `UPDATE photos SET deleted = 1, trashed_at = NULL, erase_at = NULL, name = '', shot = '',
         thumbnail = NULL, preview = NULL, color = NULL, change = ${LAST_CHANGE} + new.number
       FROM (SELECT id, row_number() OVER (ORDER BY id) AS number FROM ${mine}) AS new
       WHERE photos.id = new.id`,
    ),
    DB.prepare(TAKE_CHANGES),
  ]);
  return results[6]?.meta.changes ?? 0;
}

/**
 * A few of the photos that wait for it, whoever has asked for them. Also goes
 * on with what another request has left behind.
 */
export async function tryEraseSome(env: Env): Promise<Result<ErasedPhotos>> {
  const { DB } = env;
  const now = Date.now();
  const lease = now + LEASE;
  const { results } = await DB.prepare(
    `UPDATE photos SET erase_at = ?2 + (number > (amount + 1) / 2)
     FROM (SELECT id, row_number() OVER (ORDER BY id) AS number, count(*) OVER () AS amount
           FROM (SELECT id FROM photos
                 WHERE erase_at = (SELECT min(erase_at) FROM photos WHERE erase_at <= ?1)
                 LIMIT ${PHOTOS_AT_ONCE})) AS mine
     WHERE photos.id = mine.id
     RETURNING photos.id`,
  )
    .bind(now, lease)
    .all<{ id: string }>();
  const photos = results.map(({ id }) => id);
  let erased = 0;
  if (photos.length > 0) {
    const deleted = await tryDeleteFiles(env, photos, lease);
    if (deleted.ok && deleted.value) {
      erased = await removeRows(DB, photos, lease);
    } else {
      // So that the next request does not have to wait.
      await DB.prepare(`UPDATE photos SET erase_at = erase_at - ${LEASE} WHERE ${IS_MINE}`)
        .bind(JSON.stringify(photos), lease)
        .run();
      if (!deleted.ok) return deleted;
    }
  }
  const cleaned = await tryCleanStrays(env);
  if (!cleaned.ok) return cleaned;
  const left = await DB.prepare(
    'SELECT count(*) AS left FROM photos WHERE erase_at IS NOT NULL',
  ).first<{ left: number }>();
  return ok({ erased, left: left?.left ?? 0 });
}

/** A photo has this file and keeps it. */
const HAS_PHOTO = `EXISTS (SELECT 1 FROM files JOIN photos ON photos.id = photo_id
  WHERE files.hash = strays.hash AND erase_at IS NULL)`;

/** For an original that has just been stored, although its photo is gone or going. */
export async function tryRemoveStray(env: Env, hash: string): Promise<Result<null>> {
  // If someone is deleting it right now, that may have been too early for this
  // object. Then they do not finish, and it is done again after LEASE.
  await env.DB.prepare(
    `INSERT INTO strays (hash, clean_at) VALUES (?, ?)
     ON CONFLICT DO UPDATE SET clean_at = iif(leaving, clean_at + 1, excluded.clean_at)`,
  )
    .bind(hash, Date.now())
    .run();
  return tryCleanStrays(env);
}

async function tryCleanStrays({ DB, FILES }: Env): Promise<Result<null>> {
  const now = Date.now();
  const lease = now + LEASE;
  const [claimed] = await DB.batch([
    DB.prepare(
      `UPDATE strays SET leaving = 1, clean_at = ?2 WHERE hash IN
         (SELECT hash FROM strays WHERE clean_at <= ?1 AND NOT ${HAS_PHOTO} LIMIT 100)
       RETURNING hash`,
    ).bind(now, lease),
    // Someone has imported it again, so it is where it belongs.
    DB.prepare(`DELETE FROM strays WHERE clean_at <= ?1 AND ${HAS_PHOTO}`).bind(now),
    // Whoever is adding this file at the moment has to read again.
    DB.prepare(
      `UPDATE library SET last_change = last_change + 1
       WHERE EXISTS (SELECT 1 FROM strays WHERE clean_at = ?)`,
    ).bind(lease),
  ]);
  const hashes = ((claimed?.results ?? []) as { hash: string }[]).map(({ hash }) => hash);
  if (hashes.length === 0) return ok(null);
  const deleted = await tryStorage(() => FILES.delete(hashes.map(originalKey)));
  if (!deleted.ok) return deleted;
  await DB.prepare(
    'DELETE FROM strays WHERE clean_at = ?2 AND hash IN (SELECT value FROM json_each(?1))',
  )
    .bind(JSON.stringify(hashes), lease)
    .run();
  return ok(null);
}
