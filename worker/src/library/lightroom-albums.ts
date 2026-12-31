// The albums of Lightroom, see `BringAlbums` in shared/lightroom.ts.
//
// `lightroom_albums` remembers which album here one of Lightroom has become. So
// it stays the same one when someone gives it another name, and it does not come
// back when someone deletes it. `lightroom_photos.albums` remembers for each
// photo that its albums have had their turn.
//
// One batch finds or makes the albums and fills them. So two pages that send the
// same at once, or one that sends it again, never make a second one.
import { cleanAlbumName } from '../../../shared/albums.ts';
import {
  type BringAlbums,
  type BroughtAlbums,
  type LightroomAlbum,
  MAX_LIGHTROOM_ALBUMS,
  MAX_LIGHTROOM_ENTRIES,
  MAX_LIGHTROOM_PHOTOS,
} from '../../../shared/lightroom.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { LAST_CHANGE, takeChanges } from './changes.ts';
import { invalid } from './failure.ts';
import { isLightroomId } from './lightroom.ts';
import { isId, isObject, type Unknown } from './validate.ts';

function isAlbum(value: unknown): value is LightroomAlbum {
  if (!isObject(value)) return false;
  const { id, name, album, cover } = value as Unknown<LightroomAlbum>;
  const isName = typeof name === 'string' && name === cleanAlbumName(name);
  return isLightroomId(id) && isName && isId(album) && (cover === null || isLightroomId(cover));
}

function tryRead(body: unknown): Result<BringAlbums> {
  const { albums, photos } = (body ?? {}) as Unknown<BringAlbums>;
  if (!Array.isArray(albums) || !Array.isArray(photos)) return invalid('Send albums and photos.');
  if (albums.length > MAX_LIGHTROOM_ALBUMS || photos.length > MAX_LIGHTROOM_PHOTOS) {
    return invalid(`Send up to ${MAX_LIGHTROOM_PHOTOS} photos and ${MAX_LIGHTROOM_ALBUMS} albums.`);
  }
  if (!albums.every(isAlbum)) return invalid('An album is not complete.');
  const known = new Set(albums.map(({ id }) => id));
  if (known.size < albums.length) return invalid('An album is there twice.');
  let entries = 0;
  for (const photo of photos as unknown[]) {
    if (!isObject(photo)) return invalid('A photo is not complete.');
    const { id, albums: own } = photo as Unknown<BringAlbums['photos'][0]>;
    // Otherwise the photo would never come into the one that is missing.
    if (!isLightroomId(id) || !Array.isArray(own) || !own.every((album) => known.has(album))) {
      return invalid('A photo is not complete.');
    }
    entries += own.length;
  }
  return entries > MAX_LIGHTROOM_ENTRIES
    ? invalid(`Send up to ${MAX_LIGHTROOM_ENTRIES} albums of photos.`)
    : ok({ albums, photos });
}

/** `?1` are the photos. Those whose turn it is: they are here, and it is the first time. */
const READY = `json_each(?1) AS sent
  CROSS JOIN lightroom_photos AS mine ON mine.id = sent.value ->> 'id' AND mine.albums = 0
  CROSS JOIN files ON files.hash = mine.hash
  CROSS JOIN photos ON photos.id = files.photo_id AND photos.deleted = 0 AND erase_at IS NULL`;
/** Each photo with each of its albums. */
const ENTRIES = `${READY} CROSS JOIN json_each(sent.value, '$.albums') AS entry`;

/**
 * `?2` are the albums. When several have the same name, here or there, they are
 * one: the first of them.
 */
const CHOOSE = `
  INSERT INTO lightroom_albums (id, album_id)
  SELECT wanted.id, ifnull(same.id, wanted.album)
  FROM (SELECT value ->> 'id' AS id, value ->> 'name' AS name,
               first_value(value ->> 'album') OVER (PARTITION BY value ->> 'name' ORDER BY key) AS album
        FROM json_each(?2)
        WHERE value ->> 'id' IN (SELECT entry.value FROM ${ENTRIES})
          AND NOT EXISTS (SELECT 1 FROM lightroom_albums WHERE id = value ->> 'id')) AS wanted
  LEFT JOIN (SELECT name, min(id) AS id FROM albums WHERE deleted = 0 GROUP BY name) AS same
    ON same.name = wanted.name
  WHERE true
  ON CONFLICT DO NOTHING`;
/** The sent ones, with what they have become. */
const CHOSEN = `json_each(?2) AS sent_album
  CROSS JOIN lightroom_albums AS chosen ON chosen.id = sent_album.value ->> 'id'`;
const ADD = `
  INSERT INTO albums (id, change, name)
  SELECT album_id, ${LAST_CHANGE} + row_number() OVER (ORDER BY album_id), name
  FROM (SELECT album_id, min(sent_album.value ->> 'name') AS name FROM ${CHOSEN}
        WHERE NOT EXISTS (SELECT 1 FROM albums WHERE id = album_id) GROUP BY album_id)`;

/** One that was taken out has a row as well, and stays out. */
const PUT = `
  INSERT INTO album_photos (album_id, photo_id, change, present)
  SELECT album, photo, ${LAST_CHANGE} + row_number() OVER (ORDER BY album, photo), 1
  FROM (SELECT DISTINCT albums.id AS album, photos.id AS photo
        FROM ${ENTRIES}
        CROSS JOIN lightroom_albums AS chosen ON chosen.id = entry.value
        CROSS JOIN albums ON albums.id = chosen.album_id AND albums.deleted = 0
        WHERE NOT EXISTS (SELECT 1 FROM album_photos
                          WHERE album_id = albums.id AND photo_id = photos.id))`;

/** Whose photo is in the album by now, also when it has come with an earlier request. */
const COVERS = `SELECT chosen.id AS mine, albums.id AS album, photos.id AS photo
  FROM ${CHOSEN} AND chosen.covered = 0
  CROSS JOIN lightroom_photos AS theirs ON theirs.id = sent_album.value ->> 'cover'
  CROSS JOIN files ON files.hash = theirs.hash
  CROSS JOIN photos ON photos.id = files.photo_id
  CROSS JOIN albums ON albums.id = chosen.album_id
  CROSS JOIN album_photos AS entry ON entry.album_id = albums.id AND entry.photo_id = photos.id
    AND entry.present`;
const COVER = `
  UPDATE albums SET cover = new.photo, change = ${LAST_CHANGE} + new.number
  FROM (SELECT album, min(photo) AS photo, row_number() OVER (ORDER BY album) AS number
        FROM (${COVERS}) CROSS JOIN albums ON albums.id = album
        WHERE albums.cover IS NULL AND albums.deleted = 0 GROUP BY album) AS new
  WHERE albums.id = new.album`;
const COVERED = `UPDATE lightroom_albums SET covered = 1 WHERE id IN (SELECT mine FROM (${COVERS}))`;

const DONE = `UPDATE lightroom_photos SET albums = 1 WHERE id IN (SELECT mine.id FROM ${READY})`;

export async function tryBringAlbums(
  DB: D1Database,
  body: unknown,
): Promise<Result<BroughtAlbums>> {
  const sent = tryRead(body);
  if (!sent.ok) return sent;
  const photos = JSON.stringify(sent.value.photos);
  const albums = JSON.stringify(sent.value.albums);
  const results = await DB.batch([
    DB.prepare(CHOOSE).bind(photos, albums),
    DB.prepare(ADD.replaceAll('?2', '?1')).bind(albums),
    DB.prepare(takeChanges('albums')),
    DB.prepare(PUT).bind(photos),
    DB.prepare(takeChanges('album_photos')),
    DB.prepare(COVER.replaceAll('?2', '?1')).bind(albums),
    DB.prepare(takeChanges('albums')),
    DB.prepare(COVERED.replaceAll('?2', '?1')).bind(albums),
    DB.prepare(DONE).bind(photos),
    DB.prepare(
      `SELECT sent.value ->> 'id' AS id FROM json_each(?1) AS sent
       WHERE NOT EXISTS (SELECT 1 FROM lightroom_photos
                         WHERE id = sent.value ->> 'id' AND albums = 1)`,
    ).bind(photos),
    DB.prepare(
      `SELECT DISTINCT albums.id FROM ${CHOSEN.replaceAll('?2', '?1')}
       CROSS JOIN albums ON albums.id = chosen.album_id AND albums.deleted = 0`,
    ).bind(albums),
  ]);
  const idsOf = (index: number) =>
    ((results[index]?.results ?? []) as { id: string }[]).map(({ id }) => id);
  return ok({ unknown: idsOf(9), albums: idsOf(10) });
}
