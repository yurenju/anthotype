import type { FileState, FileToCheck } from '../../../shared/library.ts';
import { nameOf, shotOf } from '../../../shared/photos.ts';

// `CROSS JOIN` keeps the order, so the database looks up each file by an index
// and never reads the whole table.
const BY_HASH = `
  SELECT asked.value ->> 'at' AS at, files.stored_at IS NOT NULL AS stored
  FROM json_each(?) AS asked CROSS JOIN files ON files.hash = asked.value ->> 'hash'`;
const BY_NAME = `
  SELECT asked.value ->> 'at' AS at, max(files.stored_at IS NOT NULL) AS stored
  FROM json_each(?) AS asked
  CROSS JOIN photos ON photos.shot = asked.value ->> 'shot' AND photos.deleted = 0
  CROSS JOIN files ON files.photo_id = photos.id
  WHERE files.name = asked.value ->> 'name' AND files.size = asked.value ->> 'size'
    AND files.captured_at / 1000 = (asked.value ->> 'capturedAt') / 1000
  GROUP BY at`;

/** Which of these files are already in the library. */
export async function checkFiles(DB: D1Database, files: FileToCheck[]): Promise<FileState[]> {
  const hashes: object[] = [];
  const names: object[] = [];
  for (const [at, file] of files.entries()) {
    if ('hash' in file) hashes.push({ at, hash: file.hash });
    // Without a capture time, two scans of the same size would look the same.
    else if (file.capturedAt !== null) {
      const { name, size, capturedAt } = file;
      names.push({ at, name: nameOf(name), shot: shotOf(name), size, capturedAt });
    }
  }
  const states = files.map((): FileState => 'new');
  const answers = await DB.batch<{ at: number; stored: 0 | 1 }>([
    DB.prepare(BY_HASH).bind(JSON.stringify(hashes)),
    DB.prepare(BY_NAME).bind(JSON.stringify(names)),
  ]);
  for (const { at, stored } of answers.flatMap(({ results }) => results)) {
    states[at] = stored ? 'stored' : 'waiting';
  }
  return states;
}
