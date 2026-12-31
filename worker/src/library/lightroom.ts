// What comes from Lightroom besides the files, see shared/lightroom.ts.
//
// Everything about a photo comes once. After that, only what someone says here
// counts, also when they take it away again. So a row in `lightroom_photos`
// decides, and not whether the photo has a flag or stars now.
//
// A photo may have two files, and Lightroom has marks for each of them. They may
// come in different requests. The higher stars count, and keeping comes before
// rejecting. So the second file may still change what the first one has brought,
// but only while the photo looks the way the first one has left it.
import type { Flag, Stars } from '../../../shared/library.ts';
import { isFlag, isStars } from '../../../shared/library.ts';
import {
  type BringMarks,
  type BroughtMarks,
  type CheckedLightroom,
  type CheckLightroom,
  type LightroomMarks,
  type LightroomPhoto,
  type LightroomState,
  MAX_LIGHTROOM_ALBUMS,
  MAX_LIGHTROOM_PHOTOS,
} from '../../../shared/lightroom.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { LAST_CHANGE, TAKE_CHANGES } from './changes.ts';
import { invalid } from './failure.ts';
import { isHash, isObject, type Unknown } from './validate.ts';

export const isLightroomId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{8,64}$/.test(value);

function tryReadPhotos<T>(
  body: unknown,
  isFine: (
    photo: Unknown<LightroomPhoto & { flag: Flag; stars: Stars; turned: boolean }>,
  ) => boolean,
): Result<T[]> {
  const { photos } = (body ?? {}) as { photos?: unknown };
  if (!Array.isArray(photos) || photos.length > MAX_LIGHTROOM_PHOTOS) {
    return invalid(`Send up to ${MAX_LIGHTROOM_PHOTOS} photos.`);
  }
  const areFine = photos.every(
    (photo: unknown) =>
      isObject(photo) && isLightroomId((photo as { id?: unknown }).id) && isFine(photo),
  );
  return areFine ? ok(photos as T[]) : invalid('A photo is not complete.');
}

/** `LEFT JOIN` keeps the order, so each photo is looked up by an index. */
const CHECK = `
  SELECT mine.id IS NOT NULL AS marked, mine.albums, mine.turned,
         files.hash, files.size, photos.id AS photo,
         CASE WHEN photos.id IS NOT NULL THEN
                CASE WHEN erase_at IS NOT NULL THEN 'removed'
                     WHEN trashed_at IS NOT NULL
                       THEN iif(stored_at IS NULL, 'waiting-in-trash', 'removed')
                     WHEN stored_at IS NOT NULL THEN 'stored' ELSE 'waiting' END
              WHEN mine.id IS NOT NULL OR erased_files.hash IS NOT NULL THEN 'removed'
              ELSE 'new' END AS state
  FROM json_each(?) AS asked
  LEFT JOIN lightroom_photos AS mine ON mine.id = asked.value ->> 'id'
  LEFT JOIN files ON files.hash = ifnull(mine.hash, asked.value ->> 'hash')
  LEFT JOIN photos ON photos.id = files.photo_id
  LEFT JOIN erased_files ON erased_files.hash = asked.value ->> 'hash'
  ORDER BY asked.key`;

type CheckRow = { marked: 0 | 1; state: LightroomState; albums: 0 | 1 | null } & {
  turned: 0 | 1 | null;
  photo: string | null;
  hash: string;
  size: number;
};
const areAlbumIds = (albums: unknown): boolean =>
  Array.isArray(albums) && albums.length <= MAX_LIGHTROOM_ALBUMS && albums.every(isLightroomId);

export async function tryCheckLightroom(
  DB: D1Database,
  body: unknown,
): Promise<Result<CheckedLightroom>> {
  const asked = tryReadPhotos<CheckLightroom['photos'][0]>(
    body,
    ({ hash }) => hash === null || isHash(hash),
  );
  if (!asked.ok) return asked;
  const { albums = [] } = body as CheckLightroom;
  if (!areAlbumIds(albums)) return invalid(`Ask for up to ${MAX_LIGHTROOM_ALBUMS} albums.`);
  const [photos, deleted] = await DB.batch([
    DB.prepare(CHECK).bind(JSON.stringify(asked.value)),
    DB.prepare(
      `SELECT mine.id FROM json_each(?) AS asked
       CROSS JOIN lightroom_albums AS mine ON mine.id = asked.value
       CROSS JOIN albums ON albums.id = mine.album_id AND albums.deleted`,
    ).bind(JSON.stringify(albums)),
  ]);
  return ok({
    photos: ((photos?.results ?? []) as CheckRow[]).map(
      ({ marked, state, albums, turned, photo, hash, size }) => ({
        ...{ state, isMarked: marked === 1, hasAlbums: albums === 1, isTurned: turned === 1 },
        file: photo === null ? null : { hash, size, photo },
      }),
    ),
    deletedAlbums: ((deleted?.results ?? []) as { id: string }[]).map(({ id }) => id),
  });
}

/** `?1` is the list. Nothing happens to photos that are gone. */
const SENT = `json_each(?1) AS sent
  CROSS JOIN files ON files.hash = sent.value ->> 'hash'
  CROSS JOIN photos ON photos.id = files.photo_id AND deleted = 0 AND erase_at IS NULL`;
/** What the other file has brought before. */
const BEFORE = `FROM files AS theirs CROSS JOIN lightroom_photos AS before ON before.hash = theirs.hash
  WHERE theirs.photo_id = photos.id`;

/** So that the largest one counts. */
const rank = (flag: string) => `CASE ${flag} WHEN 1 THEN 2 WHEN -1 THEN 1 ELSE 0 END`;
/** The other way round. */
const flagOf = (rank: string) => `CASE ${rank} WHEN 2 THEN 1 WHEN 1 THEN -1 ELSE 0 END`;

/** Whether nobody has said anything here, except the other file. */
const isOpen = (now: string, best: string) => `
  CASE WHEN EXISTS (SELECT 1 ${BEFORE}) THEN ifnull(${now} = (SELECT max(${best}) ${BEFORE}), 0)
       ELSE ${now} = 0 END`;

/** Before UPDATE, because it has to see what the photo was like. `?2` names this request. */
const REMEMBER = `
  INSERT INTO lightroom_photos (id, hash, request, flag, stars, turned)
  SELECT sent.value ->> 'id', files.hash, ?2,
         iif(${isOpen(rank('photos.flag'), `iif(before.flag IS NULL, NULL, ${rank('before.flag')})`)}, sent.value ->> 'flag', NULL),
         iif(${isOpen('photos.stars', 'before.stars')}, sent.value ->> 'stars', NULL),
         ifnull(sent.value ->> 'turned', 0)
  FROM ${SENT}
  WHERE true
  ON CONFLICT DO NOTHING`;

/** For those whose marks have come before. */
const TURNED = `
  UPDATE lightroom_photos SET turned = 1 WHERE turned = 0
    AND id IN (SELECT value ->> 'id' FROM json_each(?) WHERE value ->> 'turned')`;

/** Only by the rows that this request has written. The others have had their turn. */
const UPDATE = `
  UPDATE photos SET flag = new.flag, stars = new.stars, change = ${LAST_CHANGE} + new.number
  FROM (
    SELECT id, ${flagOf('rank')} AS flag, stars, row_number() OVER (ORDER BY id) AS number
    FROM (
      SELECT photos.id, photos.stars AS stars_now, ${rank('photos.flag')} AS rank_now,
             max(photos.stars, ifnull(max(mine.stars), 0)) AS stars,
             max(${rank('photos.flag')}, max(${rank('mine.flag')})) AS rank
      FROM ${SENT}
      CROSS JOIN lightroom_photos AS mine ON mine.id = sent.value ->> 'id' AND mine.request = ?2
      GROUP BY photos.id
    ) WHERE stars <> stars_now OR rank <> rank_now
  ) AS new
  WHERE photos.id = new.id`;

export async function tryBringMarks(DB: D1Database, body: unknown): Promise<Result<BroughtMarks>> {
  const sent = tryReadPhotos<BringMarks['photos'][0]>(
    body,
    ({ hash, flag, stars, turned }) =>
      isHash(hash) &&
      isFlag(flag) &&
      isStars(stars) &&
      (turned === undefined || typeof turned === 'boolean'),
  );
  if (!sent.ok) return sent;
  const photos = JSON.stringify(sent.value satisfies LightroomMarks[]);
  const request = crypto.randomUUID().slice(0, 8);
  const results = await DB.batch([
    DB.prepare(REMEMBER).bind(photos, request),
    DB.prepare(UPDATE).bind(photos, request),
    DB.prepare(TAKE_CHANGES),
    DB.prepare(
      `SELECT sent.value ->> 'id' AS id FROM json_each(?) AS sent
       WHERE NOT EXISTS (SELECT 1 FROM lightroom_photos WHERE id = sent.value ->> 'id')`,
    ).bind(photos),
    DB.prepare(TURNED).bind(photos),
  ]);
  return ok({ unknown: ((results[3]?.results ?? []) as { id: string }[]).map(({ id }) => id) });
}
