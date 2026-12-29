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
const UPDATE = `
  UPDATE photos SET flag = new.flag, stars = new.stars, change = ${LAST_CHANGE} + new.number
  FROM (
    SELECT photos.id, row_number() OVER (ORDER BY key) AS number,
           ifnull(value ->> 'flag', photos.flag) AS flag,
           ifnull(value ->> 'stars', photos.stars) AS stars
    FROM json_each(?1) CROSS JOIN photos ON photos.id = value ->> 'id' AND deleted = 0
    WHERE photos.flag <> ifnull(value ->> 'flag', photos.flag)
       OR photos.stars <> ifnull(value ->> 'stars', photos.stars)
  ) AS new
  WHERE photos.id = new.id`;

export async function tryUpdatePhotos(
  DB: D1Database,
  body: unknown,
): Promise<Result<UpdatedPhotos>> {
  const updates = tryReadUpdates(body);
  if (!updates.ok) return updates;
  const photos = JSON.stringify(updates.value);
  const [, , library, unknown] = await DB.batch([
    DB.prepare(UPDATE).bind(photos),
    DB.prepare(TAKE_CHANGES),
    DB.prepare('SELECT library_id AS library, last_change AS change FROM library'),
    DB.prepare(
      `SELECT value ->> 'id' AS id FROM json_each(?) WHERE NOT EXISTS (
         SELECT 1 FROM photos WHERE photos.id = value ->> 'id' AND deleted = 0)`,
    ).bind(photos),
  ]);
  const now = library?.results[0] as Pick<UpdatedPhotos, 'library' | 'change'>;
  const ids = (unknown?.results ?? []) as { id: string }[];
  return ok({ ...now, unknown: ids.map(({ id }) => id) });
}
