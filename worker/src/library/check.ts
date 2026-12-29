import type { CheckedFiles, FileState, FileToCheck } from '../../../shared/library.ts';
import { nameOf, shotOf, startOfSecond } from '../../../shared/photos.ts';

// `CROSS JOIN` keeps the order, so the database looks up each file by an index
// and never reads the whole table.
const BY_HASH = `
  SELECT asked.value ->> 'at' AS at, files.stored_at IS NOT NULL AS stored,
         files.photo_id AS photo, trashed_at IS NOT NULL AS trashed
  FROM json_each(?) AS asked CROSS JOIN files ON files.hash = asked.value ->> 'hash'
  CROSS JOIN photos ON photos.id = files.photo_id AND erase_at IS NULL`;
const BY_NAME = `
  SELECT asked.value ->> 'at' AS at, max(files.stored_at IS NOT NULL) AS stored,
         min(files.photo_id) AS photo, min(trashed_at IS NOT NULL) AS trashed
  FROM json_each(?) AS asked
  CROSS JOIN files ON files.name = asked.value ->> 'name' AND files.size = asked.value ->> 'size'
    AND files.captured_at BETWEEN asked.value ->> 'second' AND (asked.value ->> 'second') + 999
  CROSS JOIN photos ON photos.id = files.photo_id AND erase_at IS NULL
  GROUP BY at`;
/** The first rule of `findPhoto`: the same shot in the same second. A photo in the trash comes last. */
const BY_SHOT = `
  SELECT asked.value ->> 'at' AS at, min(photos.id) AS photo,
         min(photos.id) FILTER (WHERE trashed_at IS NULL) AS kept
  FROM json_each(?) AS asked
  CROSS JOIN photos ON photos.shot = asked.value ->> 'shot' AND photos.deleted = 0
    AND photos.taken_at BETWEEN asked.value ->> 'second' AND (asked.value ->> 'second') + 999
  WHERE photos.taken_by_camera = 1 AND photos.erase_at IS NULL
  GROUP BY at`;
/** Also while it is being erased, because nothing can stop that anymore. */
const ERASED = `
  SELECT erased_files.hash
  FROM json_each(?1) AS asked CROSS JOIN erased_files ON erased_files.hash = asked.value ->> 'hash'
  WHERE NOT EXISTS (SELECT 1 FROM files WHERE files.hash = erased_files.hash)
  UNION
  SELECT files.hash
  FROM json_each(?1) AS asked CROSS JOIN files ON files.hash = asked.value ->> 'hash'
  CROSS JOIN photos ON photos.id = files.photo_id AND erase_at IS NOT NULL`;

interface Answer {
  at: number;
  stored: 0 | 1;
  photo: string;
  trashed: 0 | 1;
}

/** Which of these files are already in the library, and where they belong. */
export async function checkFiles(DB: D1Database, files: FileToCheck[]): Promise<CheckedFiles> {
  const hashes: object[] = [];
  const names: object[] = [];
  const shots: object[] = [];
  for (const [at, file] of files.entries()) {
    const { name = '', capturedAt = null } = file;
    const second = capturedAt === null ? null : startOfSecond(capturedAt);
    const shot = shotOf(name);
    if (shot && second !== null) shots.push({ at, shot, second });
    if ('hash' in file) hashes.push({ at, hash: file.hash });
    // Without a capture time, two scans of the same size would look the same.
    else if (second !== null) names.push({ at, name: nameOf(name), size: file.size, second });
  }
  const states = files.map((): FileState => 'new');
  const photos = files.map((): string | null => null);
  const trashed = files.map((): string | null => null);
  const [byShot, byHash, byName, gone] = await DB.batch([
    DB.prepare(BY_SHOT).bind(JSON.stringify(shots)),
    DB.prepare(BY_HASH).bind(JSON.stringify(hashes)),
    DB.prepare(BY_NAME).bind(JSON.stringify(names)),
    DB.prepare(ERASED).bind(JSON.stringify(hashes)),
  ]);
  const shotRows = (byShot?.results ?? []) as { at: number; photo: string; kept: string | null }[];
  for (const { at, photo, kept } of shotRows) {
    if ('hash' in (files[at] as FileToCheck)) photos[at] = kept;
    if (!kept) trashed[at] = photo;
  }
  // The same content belongs where it already is.
  for (const { at, stored, photo, trashed: isTrashed } of (byHash?.results ?? []) as Answer[]) {
    states[at] = stored ? 'stored' : 'waiting';
    photos[at] = photo;
    trashed[at] = isTrashed ? photo : null;
  }
  for (const { at, stored, photo, trashed: isTrashed } of (byName?.results ?? []) as Answer[]) {
    states[at] = stored ? 'stored' : 'waiting';
    trashed[at] = isTrashed ? photo : null;
  }
  const erased = ((gone?.results ?? []) as { hash: string }[]).map(({ hash }) => hash);
  return { files: states, photos, trashed, erased };
}
