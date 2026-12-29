// What is in the trash. How photos get there is in update.ts, and how they are
// deleted for good in erase.ts. A photo that is being erased is already gone here.
import type { FirstTrashBatch, TrashBatch, TrashChanges } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { TIME_IN_TRASH } from '../../../shared/trash.ts';
import {
  BATCH,
  type ChangesRequest,
  type Json,
  PHOTOS_WITH_EDITS,
  ROW,
  tryListChangesAs,
} from './changes.ts';
import { invalid } from './failure.ts';

export const IS_IN_TRASH = 'trashed_at IS NOT NULL AND erase_at IS NULL';
/** When a photo in the trash is erased. The only place that decides it. */
export const ENDS = `max(trashed_at + ${TIME_IN_TRASH}, (SELECT trash_kept_until FROM library))`;
const ENTRY = `json_array(json(${ROW}),
  (SELECT ifnull(sum(size), 0) FROM files WHERE files.photo_id = photos.id), ${ENDS})`;

/** Without `before`, it is the first batch. */
export async function tryListTrash(
  DB: D1Database,
  before?: string,
): Promise<Result<Json<FirstTrashBatch | TrashBatch>>> {
  const [, trashedAt, id] = before?.match(/^(\d{1,15})_([0-9a-f-]{36})$/) ?? [];
  if (before !== undefined && (!trashedAt || !id)) {
    return invalid('Ask with the `next` of the last answer.');
  }
  const [library, batch] = await DB.batch([
    DB.prepare('SELECT last_change AS change, library_id AS library FROM library'),
    DB.prepare(
      `SELECT json_group_array(json(entry) ORDER BY trashed_at DESC, id DESC) AS photos,
              iif(count(*) = ?1, min(trashed_at) || '_' || min(id) FILTER (WHERE number = ?1), NULL) AS next
       FROM (SELECT ${ENTRY} AS entry, trashed_at, id,
                    row_number() OVER (ORDER BY trashed_at DESC, id DESC) AS number
             FROM ${PHOTOS_WITH_EDITS}
             WHERE ${IS_IN_TRASH} ${before === undefined ? '' : 'AND (trashed_at, id) < (?2, ?3)'}
             ORDER BY trashed_at DESC, id DESC LIMIT ?1)`,
    ).bind(BATCH, ...(before === undefined ? [] : [Number(trashedAt), id])),
  ]);
  const now = library?.results[0] as { change: number; library: string };
  const { photos, next } = (batch as D1Result<{ photos: string; next: string | null }>)
    .results[0] as { photos: string; next: string | null };
  // Later batches do not have it, because only the first one counts.
  const position = before === undefined ? `"change":${now.change},` : '';
  return ok(
    `{${position}"library":"${now.library}","photos":${photos},"next":${JSON.stringify(next)}}`,
  );
}

export const tryListTrashChanges = (
  DB: D1Database,
  request: ChangesRequest,
): Promise<Result<Json<TrashChanges>>> =>
  tryListChangesAs(
    DB,
    `CASE WHEN ${IS_IN_TRASH} THEN ${ENTRY} ELSE json_array(json_array(id), 0) END`,
    request,
  );
