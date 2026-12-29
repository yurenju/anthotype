// Erases what was in the trash for its whole time. scheduled.ts calls it every
// two minutes for one hour of the day, see wrangler.jsonc.
//
// - Each run is one invocation, with the same limits as a request. So it marks
//   as many photos as it can erase, and no more: the others can still come back.
//   It also keeps something of the daily limit of D1 for imports.
// - What waits already takes up room in it, so nothing piles up while erasing
//   does not work. A photo that can never be erased only takes the room of one.
// - If a run stops, its photos are marked already. The next run, or the next
//   page that opens the library, goes on with them, see erase.ts. The same goes
//   for what someone has erased by hand.
import { TIME_IN_TRASH } from '../../../shared/trash.ts';
import { TAKE_CHANGES } from './changes.ts';
import { markErased, PHOTOS_AT_ONCE } from './erase.ts';
import { beginWeek, ENDS, IS_IN_TRASH } from './trash.ts';

/**
 * Step 1 of erasing for the photos that have waited longest. A return that
 * arrives at the same time comes before it or finds nothing. Returns how many
 * they are.
 */
export async function beginExpired(DB: D1Database): Promise<number> {
  const now = Date.now();
  const [, marked] = await DB.batch([
    beginWeek(DB),
    DB.prepare(
      markErased(
        // ENDS decides. The time before it only finds them in the index. Below
        // zero, LIMIT would allow all of them.
        `SELECT id, row_number() OVER (ORDER BY trashed_at, id) AS number FROM photos
         WHERE ${IS_IN_TRASH} AND trashed_at <= ?1 - ${TIME_IN_TRASH} AND ${ENDS} <= ?1
         ORDER BY trashed_at, id
         LIMIT max(0, ${PHOTOS_AT_ONCE} -
           (SELECT count(*) FROM photos WHERE erase_at IS NOT NULL))`,
      ),
    ).bind(now),
    DB.prepare(TAKE_CHANGES),
    // It has to read the whole table, and most runs mark nothing. Then the first
    // part of the join has no row, and SQLite does not even begin with that.
    DB.prepare(
      `DELETE FROM imports WHERE (import_id, shot, photo_id) IN (
         SELECT import_id, shot, photo_id
         FROM (SELECT 1 FROM photos WHERE erase_at = ?1 LIMIT 1) CROSS JOIN imports
         WHERE photo_id IN (SELECT id FROM photos WHERE erase_at = ?1))`,
    ).bind(now),
  ]);
  return marked?.meta.changes ?? 0;
}
