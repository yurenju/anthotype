// Albums: what devices change about them, and the changes since a number. The
// rules are in shared/albums.ts. How devices send it is in web/src/albums.
import {
  type AlbumChanges,
  type AlbumEntry,
  type AlbumFields,
  type AlbumUpdate,
  cleanAlbumName,
  MAX_ALBUM_CHANGES,
  type UpdateAlbums,
  type UpdatedAlbums,
} from '../../../shared/albums.ts';
import { ok, type Result } from '../../../shared/result.ts';
import {
  type ChangesRequest,
  type Json,
  LAST_CHANGE,
  takeChanges,
  tryReadChangesRequest,
} from './changes.ts';
import { invalid } from './failure.ts';
import { isId, isObject, type Unknown } from './validate.ts';

/** A row has about 90 bytes, less than one of a photo. */
const BATCH = 5000;

const CHECKS: { [name in keyof AlbumFields]: (value: unknown) => boolean } = {
  name: (value) => typeof value === 'string' && value === cleanAlbumName(value),
  deleted: (value) => typeof value === 'boolean',
  cover: (value) => value === null || isId(value),
};

/** Null when something is wrong. */
function readAlbum(value: unknown): AlbumUpdate | null {
  if (!isObject(value)) return null;
  const { id, ...fields } = value as Unknown<AlbumUpdate>;
  const known = Object.entries(CHECKS).filter(([name]) => Object.hasOwn(fields, name));
  const pick = (name: string) => fields[name as keyof AlbumFields];
  const isFine = isId(id) && known.length > 0 && known.every(([name, check]) => check(pick(name)));
  return isFine ? { id, ...Object.fromEntries(known.map(([name]) => [name, pick(name)])) } : null;
}
const isEntry = (value: unknown): value is AlbumEntry =>
  Array.isArray(value) &&
  value.length === 3 &&
  isId(value[0]) &&
  isId(value[1]) &&
  (value[2] === 0 || value[2] === 1);

function tryRead(body: unknown): Result<UpdateAlbums> {
  const { albums, photos } = (body ?? {}) as Unknown<UpdateAlbums>;
  if (!Array.isArray(albums) || !Array.isArray(photos)) return invalid('Send albums and photos.');
  if (albums.length + photos.length > MAX_ALBUM_CHANGES) {
    return invalid(`Send up to ${MAX_ALBUM_CHANGES} changes.`);
  }
  const read = albums.map(readAlbum).filter((album) => album !== null);
  if (read.length < albums.length) return invalid('An album is not complete.');
  if (!photos.every(isEntry)) return invalid('A photo of an album is not complete.');
  const keys = [...read.map(({ id }) => id), ...photos.map(([album, photo]) => album + photo)];
  return new Set(keys).size < keys.length
    ? invalid('Something is there twice.')
    : ok({ albums: read, photos });
}

// `?1` is a JSON list, because D1 only allows 100 parameters. `CROSS JOIN`
// begins with that list, or SQLite would read the whole table.
const ADD_ALBUMS = `
  INSERT INTO albums (id, change, name, deleted, cover)
  SELECT value ->> 'id', ${LAST_CHANGE} + row_number() OVER (ORDER BY key),
         value ->> 'name', ifnull(value ->> 'deleted', 0), value ->> 'cover'
  FROM json_each(?1)
  WHERE value ->> 'name' IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM albums WHERE albums.id = value ->> 'id')`;
/** Null is a value as well: the album has no cover from now on. */
const COVER = `iif(json_type(value, '$.cover') IS NULL, albums.cover, value ->> 'cover')`;
/** What it was just added with is no change. */
const UPDATE_ALBUMS = `
  UPDATE albums SET name = new.name, deleted = new.deleted, cover = new.cover,
                    change = ${LAST_CHANGE} + new.number
  FROM (
    SELECT albums.id, row_number() OVER (ORDER BY key) AS number,
           ifnull(value ->> 'name', albums.name) AS name,
           ifnull(value ->> 'deleted', albums.deleted) AS deleted,
           ${COVER} AS cover
    FROM json_each(?1) CROSS JOIN albums ON albums.id = value ->> 'id'
    WHERE albums.name <> ifnull(value ->> 'name', albums.name)
       OR albums.deleted <> ifnull(value ->> 'deleted', albums.deleted)
       OR albums.cover IS NOT ${COVER}
  ) AS new
  WHERE albums.id = new.id`;

/** A photo in the trash is there, but not one that is being erased. */
const IS_THERE = `EXISTS (SELECT 1 FROM albums WHERE albums.id = value ->> 0)
  AND EXISTS (SELECT 1 FROM photos
              WHERE photos.id = value ->> 1 AND photos.deleted = 0 AND erase_at IS NULL)`;
const PUT_PHOTOS = `
  INSERT INTO album_photos (album_id, photo_id, change, present)
  SELECT value ->> 0, value ->> 1, ${LAST_CHANGE} + row_number() OVER (ORDER BY key), value ->> 2
  FROM json_each(?1)
  WHERE ${IS_THERE} AND value ->> 2 <> ifnull(
    (SELECT present FROM album_photos WHERE album_id = value ->> 0 AND photo_id = value ->> 1), 0)
  ON CONFLICT DO UPDATE SET change = excluded.change, present = excluded.present`;

export async function tryUpdateAlbums(
  DB: D1Database,
  body: unknown,
): Promise<Result<UpdatedAlbums>> {
  const update = tryRead(body);
  if (!update.ok) return update;
  const albums = JSON.stringify(update.value.albums);
  const photos = JSON.stringify(update.value.photos);
  const results = await DB.batch([
    DB.prepare(ADD_ALBUMS).bind(albums),
    DB.prepare(takeChanges('albums')),
    DB.prepare(UPDATE_ALBUMS).bind(albums),
    DB.prepare(takeChanges('albums')),
    DB.prepare(PUT_PHOTOS).bind(photos),
    DB.prepare(takeChanges('album_photos')),
    DB.prepare('SELECT library_id AS library, last_change AS change FROM library'),
    DB.prepare(
      `SELECT value ->> 0 AS album, value ->> 1 AS photo FROM json_each(?1)
       WHERE NOT (${IS_THERE}) ORDER BY key`,
    ).bind(photos),
  ]);
  const now = results[6]?.results[0] as Pick<UpdatedAlbums, 'library' | 'change'>;
  const unknown = (results[7]?.results ?? []) as { album: string; photo: string }[];
  return ok({ ...now, unknown: unknown.map(({ album, photo }) => [album, photo]) });
}

/** `photos` is the SQL that selects the ids of those that are being erased. */
export const forgetInAlbums = (photos: string): string =>
  `DELETE FROM album_photos WHERE (album_id, photo_id) IN
     (SELECT albums.id, photos.id FROM ${photos} AS photos CROSS JOIN albums)`;

export async function tryListAlbumChanges(
  DB: D1Database,
  request: ChangesRequest,
): Promise<Result<Json<AlbumChanges>>> {
  const read = tryReadChangesRequest(request);
  if (!read.ok) return read;
  const { after, check } = read.value;
  const [library, changes] = await DB.batch([
    DB.prepare('SELECT last_change, library_id FROM library'),
    DB.prepare(
      `SELECT json_group_array(json(entry) ORDER BY change) FILTER (WHERE is_album) AS albums,
              json_group_array(json(entry) ORDER BY change) FILTER (WHERE NOT is_album) AS photos,
              count(*) AS amount, max(change) AS last
       FROM (SELECT json_array(id, name, deleted, cover) AS entry, change, 1 AS is_album
             FROM albums WHERE change > ?1
             UNION ALL
             SELECT json_array(album_id, photo_id, present), change, 0
             FROM album_photos WHERE change > ?1
             ORDER BY change LIMIT ?2)`,
    ).bind(after, BATCH),
  ]);
  const now = check(library as D1Result);
  if (!now.ok) return now;
  const { albums, photos, amount, last } = (
    changes as D1Result<{ albums: string; photos: string; amount: number; last: number }>
  ).results[0] as { albums: string; photos: string; amount: number; last: number };
  const more = amount === BATCH;
  const change = more ? last : now.value.last_change;
  return ok(
    `{"library":"${now.value.library_id}","albums":${albums},"photos":${photos},"change":${change},"more":${more}}`,
  );
}
