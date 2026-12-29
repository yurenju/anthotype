// What someone says about photos, for many of them at once. How devices send it
// is in web/src/outbox.
import {
  isFlag,
  isStars,
  MAX_PHOTOS_PER_UPDATE,
  type PhotoFields,
  type PhotoUpdate,
  type UpdatedPhotos,
  type UpdatePhotos,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { LAST_CHANGE, TAKE_CHANGES } from './changes.ts';
import { invalid } from './failure.ts';
import { isId, isObject, type Unknown } from './validate.ts';

const CHECKS: { [name in keyof PhotoFields]: (value: unknown) => boolean } = {
  flag: isFlag,
  stars: isStars,
  trashed: (value) => typeof value === 'boolean',
};

/** Without anything else that came along. Null when something is wrong. */
function readUpdate(value: unknown): PhotoUpdate | null {
  if (!isObject(value)) return null;
  const { id, ...fields } = value as Unknown<PhotoUpdate>;
  if (!isId(id)) return null;
  const known = Object.entries(CHECKS).filter(([name]) => Object.hasOwn(fields, name));
  const isFine = known.every(([name, check]) => check(fields[name as keyof PhotoFields]));
  if (!isFine || known.length === 0) return null;
  return {
    id,
    ...Object.fromEntries(known.map(([name]) => [name, fields[name as keyof PhotoFields]])),
  };
}

function tryReadUpdates(body: unknown): Result<PhotoUpdate[]> {
  const { photos } = (body ?? {}) as Unknown<UpdatePhotos>;
  if (!Array.isArray(photos) || photos.length > MAX_PHOTOS_PER_UPDATE) {
    return invalid(`Send up to ${MAX_PHOTOS_PER_UPDATE} photos.`);
  }
  const read = photos.map(readUpdate).filter((update) => update !== null);
  if (read.length < photos.length) return invalid('A photo is not complete.');
  if (new Set(read.map(({ id }) => id)).size < read.length) {
    return invalid('A photo is there twice.');
  }
  return ok(read);
}

/**
 * `?1` is a JSON list, because D1 only allows 100 parameters. `CROSS JOIN`
 * begins with that list, or SQLite would read the whole library.
 */
const SENT = `json_each(?1) CROSS JOIN photos
  ON photos.id = value ->> 'id' AND deleted = 0 AND erase_at IS NULL`;
const IS_MOVED = "(trashed_at IS NOT NULL) <> (value ->> 'trashed')";

/** `?2` is now. A photo that is in the trash already keeps its time. */
const UPDATE = `
  UPDATE photos SET flag = new.flag, stars = new.stars, trashed_at = new.trashed_at,
                    change = ${LAST_CHANGE} + new.number
  FROM (
    SELECT photos.id, row_number() OVER (ORDER BY key) AS number,
           ifnull(value ->> 'flag', photos.flag) AS flag,
           ifnull(value ->> 'stars', photos.stars) AS stars,
           CASE value ->> 'trashed' WHEN 1 THEN ifnull(trashed_at, ?2) WHEN 0 THEN NULL
             ELSE trashed_at END AS trashed_at
    FROM ${SENT}
    WHERE photos.flag <> ifnull(value ->> 'flag', photos.flag)
       OR photos.stars <> ifnull(value ->> 'stars', photos.stars)
       OR ${IS_MOVED}
  ) AS new
  WHERE photos.id = new.id`;

/**
 * Photos in the trash do not count. Only those that this request is going to
 * move, so it comes before UPDATE. The month is `monthOf` in shared/photos.ts.
 */
const COUNT_MOVED = `
  INSERT INTO months (month, photos)
  SELECT CAST(strftime('%Y%m', floor(taken_at / 1000.0), 'unixepoch') AS INTEGER) AS month,
         sum(iif(value ->> 'trashed', -1, 1)) AS difference
  FROM ${SENT} WHERE ${IS_MOVED}
  GROUP BY month HAVING difference <> 0
  ON CONFLICT (month) DO UPDATE SET photos = photos + excluded.photos`;

export async function tryUpdatePhotos(
  DB: D1Database,
  body: unknown,
): Promise<Result<UpdatedPhotos>> {
  const updates = tryReadUpdates(body);
  if (!updates.ok) return updates;
  const photos = JSON.stringify(updates.value);
  const [, , , library, unknown] = await DB.batch([
    DB.prepare(COUNT_MOVED).bind(photos),
    DB.prepare(UPDATE).bind(photos, Date.now()),
    DB.prepare(TAKE_CHANGES),
    DB.prepare('SELECT library_id AS library, last_change AS change FROM library'),
    DB.prepare(
      `SELECT value ->> 'id' AS id FROM json_each(?) WHERE NOT EXISTS (
         SELECT 1 FROM photos WHERE photos.id = value ->> 'id' AND deleted = 0 AND erase_at IS NULL)`,
    ).bind(photos),
  ]);
  const now = library?.results[0] as Pick<UpdatedPhotos, 'library' | 'change'>;
  const ids = (unknown?.results ?? []) as { id: string }[];
  return ok({ ...now, unknown: ids.map(({ id }) => id) });
}
