// Change numbers, and the lists of photos.
//
// Every write that other devices have to see raises `library.last_change` and
// puts the new number into the photo, in one D1 batch. That is why someone who
// has seen number N can never miss a change up to N:
//
// - A batch is a transaction, and a D1 database runs one at a time. So the
//   numbers become visible in the order in which they are given out. There is
//   never a moment when N can be read while N - 1 is still being written.
// - If the batch fails, the number is not given out either.
// - A photo that changes again moves to a new number at the end. Someone who
//   is reading the changes in steps finds it there instead.
// - Albums and the photos in them take their numbers from the same row, but have
//   lists of their own (albums.ts). For those of photos, such a number belongs
//   to nothing.
// - Deleted photos keep their row, with a number of its own. For these lists, a
//   photo in the trash is deleted as well (trash.ts has the others).
//
// Read replicas do not change this, because they apply the same transactions
// in the same order. They would only be behind.
//
// Someone may put back an older copy of the database, and then the same numbers
// are given out a second time. So they only count together with the random
// `library_id`, which has to be replaced after that (docs/deploy.md).
//
// The first list is read from the newest photo to the oldest and may take many
// requests. A photo that moves or is added in the meantime can be missing, but
// then its number is higher than the one that came with the first request, and
// the changes since then contain it.
import { FIRST_EDITED_AT } from '../../../shared/edits.ts';
import type { Changes, FirstBatch, PhotoBatch } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { failure, invalid } from './failure.ts';

/** Fills the largest screen. Small, because the first thumbnails wait for it. */
const FIRST_BATCH = 500;
export const BATCH = 2500;

/**
 * Gives out the next number. Put it into a batch, right before the statement
 * that writes one photo with `change = (LAST_CHANGE)`. `condition` says
 * whether that statement is going to write anything.
 */
export const nextChange = (condition: string) =>
  `UPDATE library SET last_change = last_change + 1 WHERE ${condition}`;
export const LAST_CHANGE = '(SELECT last_change FROM library)';
/**
 * For a statement that writes many rows of this table, each with a number of
 * its own: `change = (LAST_CHANGE) + 1` and so on. Put this right after it, in
 * the same batch. It writes nothing when no row has got a number.
 */
export const takeChanges = (table: 'photos' | 'albums' | 'album_photos'): string =>
  `UPDATE library SET last_change = (SELECT max(change) FROM ${table})
   WHERE last_change < (SELECT max(change) FROM ${table})`;
export const TAKE_CHANGES = takeChanges('photos');

/** At the opened photo, it is the original again, whatever the last picture was. */
export const IS_EDITED = '(ifnull(current, 0) > 0 AND edited_thumbnail IS NOT NULL)';
/**
 * Everything that is needed to know how photos look now. Of the files with
 * steps, only the one that the library shows: the last one that looks edited.
 * When none does, it is the one that was edited last. Files that only an import
 * has turned come after all that someone has edited, also after a reset. The same
 * as `lastEdited` in web/src/library/file-looks.ts.
 */
export const PHOTOS_WITH_EDITS = `photos LEFT JOIN edits ON edits.file =
  (SELECT file FROM edits WHERE edits.photo_id = photos.id
   ORDER BY edited_at >= ${FIRST_EDITED_AT} DESC, ${IS_EDITED} DESC, edited_at DESC, file LIMIT 1)`;

// SQLite writes the JSON. In the Worker, thousands of rows would take too much
// of the 10 ms.
const FLAGS = `(waiting > 0) + 2 * (NOT (displayable OR ${IS_EDITED})) + 4 * ${IS_EDITED}
  + 8 * (flag = 1) + 16 * (flag = -1) + 32 * stars`;
/** The JSON of a `PhotoRow`, from PHOTOS_WITH_EDITS. */
export const ROW = `CASE
  WHEN ${IS_EDITED}
    THEN json_array(id, taken_at, edited_ratio, edited_color, edited_thumbnail, ${FLAGS})
  WHEN thumbnail IS NULL THEN json_array(id, taken_at, ratio, color, NULL, ${FLAGS}, name)
  ELSE json_array(id, taken_at, ratio, color, thumbnail, ${FLAGS}) END`;

interface Batch {
  /** JSON, passed on without parsing it. */
  photos: string;
  amount: number;
  library: string;
}

interface Position {
  takenAt: number;
  id: string;
}

const selectBatch = (DB: D1Database, limit: number, before?: Position) =>
  DB.prepare(
    `SELECT (SELECT library_id FROM library) AS library, photos, amount,
            photos ->> '$[#-1][1]' AS takenAt, photos ->> '$[#-1][0]' AS id
     FROM (SELECT json_group_array(json(entry) ORDER BY taken_at DESC, id DESC) AS photos,
                  count(*) AS amount
           FROM (SELECT ${ROW} AS entry, taken_at, id FROM ${PHOTOS_WITH_EDITS}
                 WHERE deleted = 0 AND trashed_at IS NULL ${before ? 'AND (taken_at, id) < (?2, ?3)' : ''}
                 ORDER BY taken_at DESC, id DESC LIMIT ?1))`,
  ).bind(limit, ...(before ? [before.takenAt, before.id] : []));

/** The type says what is inside. */
export type Json<T> = string & { readonly type?: T };

function writeBatch(batch: Batch & Position, limit: number): Json<PhotoBatch> {
  const next = batch.amount < limit ? null : `${batch.takenAt}_${batch.id}`;
  return `"library":"${batch.library}","photos":${batch.photos},"next":${JSON.stringify(next)}`;
}

export async function listFirst(DB: D1Database): Promise<Json<FirstBatch>> {
  const [library, months, batch] = await DB.batch([
    DB.prepare('SELECT last_change AS value FROM library'),
    DB.prepare(
      `SELECT json_group_array(json_array(month, photos) ORDER BY month DESC) AS value
       FROM months WHERE photos > 0`,
    ),
    selectBatch(DB, FIRST_BATCH),
  ]);
  const value = (result: D1Result | undefined) =>
    (result?.results[0] as { value: string | number } | undefined)?.value;
  const photos = writeBatch(batch?.results[0] as Batch & Position, FIRST_BATCH);
  return `{"change":${value(library)},"months":${value(months)},${photos}}`;
}

export async function tryListMore(DB: D1Database, next: string): Promise<Result<Json<PhotoBatch>>> {
  const [, takenAt, id] = next.match(/^(-?\d{1,15})_([0-9a-f-]{36})$/) ?? [];
  if (!takenAt || !id) return invalid('Ask with the `next` of the last answer.');
  const batch = await selectBatch(DB, BATCH, { takenAt: Number(takenAt), id }).first<
    Batch & Position
  >();
  return ok(`{${writeBatch(batch as Batch & Position, BATCH)}}`);
}

/** As they come from the address. */
export interface ChangesRequest {
  after?: string;
  library?: string;
  limit?: number;
}

interface LibraryRow {
  last_change: number;
  library_id: string;
}
/** `check` takes the row of the library, which has to come from the same batch as the changes. */
export function tryReadChangesRequest({
  after = '',
  library: listed = '',
}: ChangesRequest): Result<{ after: number; check: (row: D1Result) => Result<LibraryRow> }> {
  if (!/^\d{1,15}$/.test(after) || !listed) {
    return invalid('Ask with the `change` and the `library` of the last answer.');
  }
  return ok({
    after: Number(after),
    check: ({ results }) => {
      const row = results[0] as unknown as LibraryRow;
      // Someone has put back an older copy of the database.
      return listed !== row.library_id || Number(after) > row.last_change
        ? failure('LIST_OUTDATED', 'The database is older than this list.')
        : ok(row);
    },
  });
}

export const tryListChanges = (
  DB: D1Database,
  request: ChangesRequest,
): Promise<Result<Json<Changes>>> =>
  tryListChangesAs(
    DB,
    `CASE WHEN deleted OR trashed_at IS NOT NULL THEN json_array(id) ELSE ${ROW} END`,
    request,
  );

/** `entry` is the SQL for the JSON of one photo. */
export async function tryListChangesAs(
  DB: D1Database,
  entry: string,
  request: ChangesRequest,
): Promise<Result<string>> {
  const read = tryReadChangesRequest(request);
  if (!read.ok) return read;
  const { limit = BATCH } = request;
  const [library, changes] = await DB.batch([
    DB.prepare('SELECT last_change, library_id FROM library'),
    DB.prepare(
      `SELECT json_group_array(json(entry) ORDER BY change) AS photos, count(*) AS amount,
              max(change) AS last
       FROM (SELECT ${entry} AS entry, change
             FROM ${PHOTOS_WITH_EDITS} WHERE change > ? ORDER BY change LIMIT ?)`,
    ).bind(read.value.after, limit),
  ]);
  const now = read.value.check(library as D1Result);
  if (!now.ok) return now;
  const { last_change, library_id } = now.value;
  const { photos, amount, last } = (changes as D1Result<Batch & { last: number | null }>)
    .results[0] as Batch & { last: number | null };
  const more = amount === limit;
  // Some numbers belong to no photo. At the end, all lists say the same one, so
  // that whoever follows two of them knows that they fit together.
  const change = more ? last : last_change;
  return ok(
    `{"library":"${library_id}","photos":${photos},"change":${change},"more":${more},"now":${Date.now()}}`,
  );
}
