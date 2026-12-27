// Adds files to the library, before their originals arrive.
import type { AddedFile, AddFiles } from '../../../shared/library.ts';
import { findPhoto, monthOf, shotOf } from '../../../shared/photos.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { failure, invalid } from './failure.ts';
import {
  COUNT_MONTHS,
  INSERT_FILES,
  INSERT_PHOTOS,
  type NewFileRow,
  type NewPhotoRow,
} from './sql.ts';
import { toThousandths } from './validate.ts';

/** Each one asks up to 11 queries, and the free plan allows 50 per request. */
const MAX_ATTEMPTS = 4;

/** A photo while the rules are applied. */
interface Draft extends NewPhotoRow {
  thumbnail: string | null;
  preview: string | null;
  names: string[];
  capturedAt: number | null;
  sameImport: boolean;
  /** Its month before this request, or null when it is new. */
  countedIn: number | null;
  changed: boolean;
}

interface PhotoRow {
  id: string;
  name: string;
  shot: string;
  taken_at: number;
  taken_by_camera: 0 | 1;
  utc_offset: number | null;
  displayable: 0 | 1;
  waiting: number;
  ratio: number | null;
  thumbnail: string | null;
  preview: string | null;
}
interface KnownRow {
  hash: string;
  photo_id: string;
  stored: 0 | 1;
  thumbnail: 0 | 1;
  preview: 0 | 1;
}
interface NameRow {
  photo_id: string;
  name: string;
  import_id: string;
}

const OF_SHOTS = 'shot IN (SELECT value FROM json_each(?)) AND deleted = 0';

/** Everything that decides where the files go. */
async function read(DB: D1Database, { files }: AddFiles) {
  const list = (values: string[]) => JSON.stringify([...new Set(values)]);
  const shots = list(files.map(({ name }) => shotOf(name)).filter(Boolean));
  const [library, known, taken, photos, names] = await DB.batch([
    DB.prepare('SELECT last_change FROM library'),
    DB.prepare(
      `SELECT hash, photo_id, stored_at IS NOT NULL AS stored,
              thumbnail IS NOT NULL AS thumbnail, preview IS NOT NULL AS preview
       FROM files JOIN photos ON photos.id = photo_id
       WHERE hash IN (SELECT value FROM json_each(?))`,
    ).bind(list(files.map(({ hash }) => hash))),
    DB.prepare('SELECT id FROM photos WHERE id IN (SELECT value FROM json_each(?))').bind(
      list(files.map(({ photoId }) => photoId)),
    ),
    DB.prepare(
      `SELECT id, name, shot, taken_at, taken_by_camera, utc_offset, displayable, waiting, ratio,
              thumbnail, preview
       FROM photos WHERE ${OF_SHOTS} ORDER BY id`,
    ).bind(shots),
    DB.prepare(
      `SELECT photo_id, name, import_id FROM files
       WHERE photo_id IN (SELECT id FROM photos WHERE ${OF_SHOTS})`,
    ).bind(shots),
  ]);
  const rows = <T>(result: D1Result | undefined) => (result?.results ?? []) as T[];
  return {
    lastChange: rows<{ last_change: number }>(library)[0]?.last_change ?? 0,
    known: rows<KnownRow>(known),
    takenIds: rows<{ id: string }>(taken).map(({ id }) => id),
    photos: rows<PhotoRow>(photos),
    names: rows<NameRow>(names),
  };
}

function toDrafts({ photos, names }: Awaited<ReturnType<typeof read>>, importId: string): Draft[] {
  const files = Map.groupBy(names, ({ photo_id }) => photo_id);
  return photos.map((photo) => {
    const own = files.get(photo.id) ?? [];
    return {
      id: photo.id,
      change: 0,
      name: photo.name,
      shot: photo.shot,
      takenAt: photo.taken_at,
      takenByCamera: photo.taken_by_camera === 1,
      utcOffset: photo.utc_offset,
      displayable: photo.displayable === 1,
      waiting: photo.waiting,
      ratio: photo.ratio,
      thumbnail: photo.thumbnail,
      preview: photo.preview,
      names: own.map(({ name }) => name),
      capturedAt: photo.taken_by_camera ? photo.taken_at : null,
      sameImport: own.some((file) => file.import_id === importId),
      countedIn: monthOf(photo.taken_at),
      changed: false,
    };
  });
}

/** Applies the rules in memory. Nothing is written yet. */
function tryPlan(request: AddFiles, state: Awaited<ReturnType<typeof read>>) {
  const drafts = toDrafts(state, request.importId);
  const usedIds = new Set(state.takenIds);
  const answers = new Map<string, AddedFile>();
  for (const { hash, photo_id, stored, thumbnail, preview } of state.known) {
    answers.set(hash, {
      hash,
      photoId: photo_id,
      stored: stored === 1,
      thumbnail: thumbnail === 1,
      preview: preview === 1,
    });
  }
  const files: NewFileRow[] = [];
  // Files with a capture time first: then it does not matter in which order
  // the files of one request come.
  const sorted = request.files.toSorted(
    (a, b) => Number(a.capturedAt === null) - Number(b.capturedAt === null),
  );
  for (const file of sorted) {
    const { hash, name, capturedAt, utcOffset, displayable } = file;
    // The same content under another name adds nothing.
    if (answers.has(hash)) continue;
    const ratio = file.ratio === null ? null : toThousandths(file.ratio);
    let photo = findPhoto(file, drafts);
    if (photo) {
      if (photo.capturedAt === null && capturedAt !== null) {
        photo.takenAt = photo.capturedAt = capturedAt;
        photo.takenByCamera = true;
      }
      photo.utcOffset ??= utcOffset;
      photo.displayable ||= displayable;
      photo.ratio ??= ratio;
      photo.waiting += 1;
      photo.names.push(name);
      photo.sameImport = true;
      photo.changed = true;
    } else {
      if (usedIds.has(file.photoId)) return invalid('Every new photo needs an id of its own.');
      usedIds.add(file.photoId);
      photo = {
        id: file.photoId,
        change: 0,
        name,
        shot: shotOf(name),
        takenAt: capturedAt ?? file.modifiedAt + file.modifiedOffset * 60_000,
        takenByCamera: capturedAt !== null,
        utcOffset,
        displayable,
        waiting: 1,
        ratio,
        thumbnail: null,
        preview: null,
        names: [name],
        capturedAt,
        sameImport: true,
        countedIn: null,
        changed: true,
      };
      drafts.push(photo);
    }
    files.push({ ...file, photoId: photo.id, importId: request.importId });
    answers.set(hash, {
      hash,
      photoId: photo.id,
      stored: false,
      thumbnail: photo.thumbnail !== null,
      preview: photo.preview !== null,
    });
  }
  const changed = drafts.filter((photo) => photo.changed);
  for (const [index, photo] of changed.entries()) photo.change = state.lastChange + index + 1;
  return ok({ files, changed, answers });
}

/** Writes the plan, unless anything has changed since `lastChange` was read. */
function write(DB: D1Database, lastChange: number, changed: Draft[], files: NewFileRow[]) {
  const months = new Map<number, number>();
  const count = (month: number, difference: number) =>
    months.set(month, (months.get(month) ?? 0) + difference);
  for (const { countedIn, takenAt } of changed) {
    if (countedIn !== null) count(countedIn, -1);
    count(monthOf(takenAt), 1);
  }
  const run = (sql: string, rows: unknown[]) => DB.prepare(sql).bind(JSON.stringify(rows));
  return DB.batch([
    // Fails as a whole when another request was faster: `last_change` cannot be NULL.
    DB.prepare(
      `INSERT INTO library (id, last_change) VALUES (1, ?2)
       ON CONFLICT (id) DO UPDATE SET last_change = CASE WHEN last_change = ?1 THEN ?2 END`,
    ).bind(lastChange, lastChange + changed.length),
    run(
      INSERT_PHOTOS,
      changed.filter(({ countedIn }) => countedIn === null),
    ),
    run(
      `UPDATE photos SET change = value ->> 'change', taken_at = value ->> 'takenAt',
         taken_by_camera = value ->> 'takenByCamera', utc_offset = value ->> 'utcOffset',
         displayable = value ->> 'displayable', waiting = value ->> 'waiting',
         ratio = value ->> 'ratio'
       FROM json_each(?) WHERE photos.id = value ->> 'id'`,
      changed.filter(({ countedIn }) => countedIn !== null),
    ),
    run(INSERT_FILES, files),
    run(
      COUNT_MONTHS,
      [...months].filter(([, difference]) => difference !== 0),
    ),
  ]);
}

const wasTooLate = (error: unknown) =>
  error instanceof Error && /constraint failed: library\.last_change/.test(error.message);

/**
 * The rules need to see all other photos, and two devices may add the two
 * files of one photo at the same moment. So this reads, decides, and only
 * writes when no other change came in between. Otherwise it starts over.
 */
export async function tryAddFiles(DB: D1Database, request: AddFiles): Promise<Result<AddedFile[]>> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const state = await read(DB, request);
    const plan = tryPlan(request, state);
    if (!plan.ok) return plan;
    const { files, changed, answers } = plan.value;
    try {
      if (files.length > 0) await write(DB, state.lastChange, changed, files);
      return ok(request.files.map(({ hash }) => answers.get(hash) as AddedFile));
    } catch (error) {
      if (!wasTooLate(error)) throw error;
    }
  }
  return failure('DATABASE_BUSY', 'Other devices keep changing the library.');
}
