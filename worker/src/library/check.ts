import type { CheckedFiles, FileState, FileToCheck } from '../../../shared/library.ts';
import { nameOf, shotOf, startOfSecond } from '../../../shared/photos.ts';

// `CROSS JOIN` keeps the order, so the database looks up each file by an index
// and never reads the whole table.
const BY_HASH = `
  SELECT asked.value ->> 'at' AS at, files.stored_at IS NOT NULL AS stored,
         files.photo_id AS photo
  FROM json_each(?) AS asked CROSS JOIN files ON files.hash = asked.value ->> 'hash'`;
const BY_NAME = `
  SELECT asked.value ->> 'at' AS at, max(files.stored_at IS NOT NULL) AS stored
  FROM json_each(?) AS asked
  CROSS JOIN files ON files.name = asked.value ->> 'name' AND files.size = asked.value ->> 'size'
    AND files.captured_at BETWEEN asked.value ->> 'second' AND (asked.value ->> 'second') + 999
  GROUP BY at`;
/** The first rule of `findPhoto`: the same shot in the same second. */
const BY_SHOT = `
  SELECT asked.value ->> 'at' AS at, min(photos.id) AS photo
  FROM json_each(?) AS asked
  CROSS JOIN photos ON photos.shot = asked.value ->> 'shot' AND photos.deleted = 0
    AND photos.taken_at BETWEEN asked.value ->> 'second' AND (asked.value ->> 'second') + 999
  WHERE photos.taken_by_camera = 1
  GROUP BY at`;

/** Which of these files are already in the library, and where they belong. */
export async function checkFiles(DB: D1Database, files: FileToCheck[]): Promise<CheckedFiles> {
  const hashes: object[] = [];
  const names: object[] = [];
  const shots: object[] = [];
  for (const [at, file] of files.entries()) {
    if ('hash' in file) {
      const { hash, name = '', capturedAt = null } = file;
      hashes.push({ at, hash });
      const shot = shotOf(name);
      if (shot && capturedAt !== null) shots.push({ at, shot, second: startOfSecond(capturedAt) });
    }
    // Without a capture time, two scans of the same size would look the same.
    else if (file.capturedAt !== null) {
      const { name, size, capturedAt } = file;
      names.push({ at, name: nameOf(name), size, second: startOfSecond(capturedAt) });
    }
  }
  const states = files.map((): FileState => 'new');
  const photos = files.map((): string | null => null);
  const [byShot, ...answers] = await DB.batch<{ at: number; stored: 0 | 1; photo?: string }>([
    DB.prepare(BY_SHOT).bind(JSON.stringify(shots)),
    DB.prepare(BY_HASH).bind(JSON.stringify(hashes)),
    DB.prepare(BY_NAME).bind(JSON.stringify(names)),
  ]);
  for (const { at, photo } of byShot?.results ?? []) photos[at] = photo ?? null;
  // The same content belongs where it already is.
  for (const { at, stored, photo } of answers.flatMap(({ results }) => results)) {
    states[at] = stored ? 'stored' : 'waiting';
    photos[at] = photo ?? null;
  }
  return { files: states, photos };
}
