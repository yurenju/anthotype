// Adds files to the library, before their originals arrive.
import type { AddedFile, AddFiles, NewFile } from '../../../shared/library.ts';
import { findPhoto, monthOf, shotOf, startOfSecond } from '../../../shared/photos.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { Env } from '../env.ts';
import { tryEraseSome } from './erase.ts';
import { failure, invalid } from './failure.ts';
import {
  COUNT_MONTHS,
  INSERT_FILES,
  INSERT_PHOTOS,
  type NewFileRow,
  type NewPhotoRow,
} from './sql.ts';
import { toThousandths } from './validate.ts';

/**
 * The free plan allows 50 queries per request. The login asks up to 2, and each
 * attempt 12: 5 to read and 7 to write. `tryEraseSome` asks up to 16 instead of
 * the last 7, so after the third attempt there is no room for it anymore.
 */
const MAX_ATTEMPTS = 4;

/** A photo while the rules are applied. */
interface Draft extends NewPhotoRow {
  thumbnail: string | null;
  preview: string | null;
  names: string[];
  /** How many of its files this app can draw. */
  drawable: number;
  capturedAt: number | null;
  sameImport: boolean;
  /** Whether `imports` already says so. */
  importKnown: boolean;
  isNew: boolean;
  /** Stays there, unless someone has chosen one of its files again. */
  trashed: boolean;
  /** Its month before this request, or null when it is new or was in the trash. */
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
  /** JSON, the names of its files. */
  names: string;
  drawable: number;
  imported: 0 | 1;
  trashed: 0 | 1;
}
interface KnownRow {
  hash: string;
  photo_id: string;
  displayable: 0 | 1;
  stored: 0 | 1;
  thumbnail: 0 | 1;
  preview: 0 | 1;
  erasing: 0 | 1;
}

/**
 * All photos that one of the files may belong to. Not just any photo with the
 * same name, because there can be thousands. `CROSS JOIN` keeps the order, so
 * each part goes through an index. `tryPlan` decides about those in the trash.
 */
const CANDIDATES = `
  SELECT id FROM photos
    WHERE id IN (SELECT photo_id FROM files WHERE hash IN (SELECT value FROM json_each(?1)))
  UNION
  SELECT value FROM json_each(?4)
  UNION
  SELECT photo_id FROM imports
    WHERE import_id = ?2 AND shot IN (SELECT value ->> 'shot' FROM json_each(?3))
  UNION
  SELECT photos.id FROM json_each(?3) AS new CROSS JOIN photos
    ON photos.shot = new.value ->> 'shot' AND photos.deleted = 0
      AND photos.taken_at BETWEEN new.value ->> 'second' AND (new.value ->> 'second') + 999`;

/** Everything that decides where the files go. */
async function read(DB: D1Database, { importId, files }: AddFiles) {
  const list = (values: string[]) => JSON.stringify([...new Set(values)]);
  const hashes = list(files.map(({ hash }) => hash));
  const shots = files
    .map(({ name, capturedAt }) => ({
      shot: shotOf(name),
      second: capturedAt === null ? null : startOfSecond(capturedAt),
    }))
    .filter(({ shot }) => shot);
  const belongsTo = files.flatMap((file) => file.belongsTo ?? []);
  const [library, known, taken, photos, leaving] = await DB.batch([
    DB.prepare('SELECT last_change FROM library'),
    DB.prepare(
      `SELECT hash, photo_id, files.displayable, stored_at IS NOT NULL AS stored,
              thumbnail IS NOT NULL AS thumbnail, preview IS NOT NULL AS preview,
              erase_at IS NOT NULL AS erasing
       FROM files JOIN photos ON photos.id = photo_id
       WHERE hash IN (SELECT value FROM json_each(?))`,
    ).bind(hashes),
    DB.prepare(
      `SELECT id, deleted OR erase_at IS NOT NULL AS erased FROM photos
       WHERE id IN (SELECT value FROM json_each(?))`,
    ).bind(list([...files.map(({ photoId }) => photoId), ...belongsTo])),
    DB.prepare(
      `SELECT id, name, shot, taken_at, taken_by_camera, utc_offset, displayable, waiting, ratio,
              thumbnail, preview, trashed_at IS NOT NULL AS trashed,
              (SELECT json_group_array(name) FROM files WHERE photo_id = photos.id) AS names,
              (SELECT count(*) FROM files WHERE photo_id = photos.id AND displayable) AS drawable,
              EXISTS (SELECT 1 FROM imports WHERE import_id = ?2 AND shot = photos.shot
                      AND photo_id = photos.id) AS imported
       FROM photos WHERE id IN (${CANDIDATES}) AND deleted = 0 AND erase_at IS NULL
       ORDER BY id`,
    ).bind(hashes, importId, JSON.stringify(shots), list(belongsTo)),
    DB.prepare(
      'SELECT hash FROM strays WHERE leaving AND hash IN (SELECT value FROM json_each(?))',
    ).bind(hashes),
  ]);
  const rows = <T>(result: D1Result | undefined) => (result?.results ?? []) as T[];
  return {
    lastChange: rows<{ last_change: number }>(library)[0]?.last_change ?? 0,
    known: rows<KnownRow>(known),
    taken: rows<{ id: string; erased: 0 | 1 }>(taken),
    photos: rows<PhotoRow>(photos),
    leaving: rows<{ hash: string }>(leaving).map(({ hash }) => hash),
  };
}

function toDrafts({ photos, known }: Awaited<ReturnType<typeof read>>): Draft[] {
  // A file from an earlier import that comes again brings its photo into this one.
  const again = new Set(known.map(({ photo_id }) => photo_id));
  return photos.map((photo) => ({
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
    names: JSON.parse(photo.names) as string[],
    drawable: photo.drawable,
    capturedAt: photo.taken_by_camera ? photo.taken_at : null,
    sameImport: photo.imported === 1 || again.has(photo.id),
    importKnown: photo.imported === 1,
    isNew: false,
    trashed: photo.trashed === 1,
    countedIn: photo.trashed ? null : monthOf(photo.taken_at),
    changed: false,
  }));
}

/**
 * The hashes of files whose photo is gone, and that photo. For good means that
 * no device brings it back that had only not heard of it.
 */
function erasedOf({ files }: AddFiles, taken: Awaited<ReturnType<typeof read>>['taken']) {
  const ids = new Set(taken.filter(({ erased }) => erased).map(({ id }) => id));
  const goneOf = ({ photoId, belongsTo, orNew }: NewFile) =>
    (orNew ? [photoId] : [belongsTo ?? '', photoId]).find((id) => ids.has(id));
  return new Map(
    files.flatMap((file): [string, string][] => {
      const gone = goneOf(file);
      return gone ? [[file.hash, gone]] : [];
    }),
  );
}

/** Applies the rules in memory. Nothing is written yet. */
function tryPlan(request: AddFiles, state: Awaited<ReturnType<typeof read>>) {
  const drafts = toDrafts(state);
  const usedIds = new Set(state.taken.map(({ id }) => id));
  const erased = erasedOf(request, state.taken);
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
  const drawable = new Map(
    state.known.map(({ hash, displayable }) => [hash, displayable === 1] as const),
  );
  const undrawable: string[] = [];
  const files: NewFileRow[] = [];
  // Files with a capture time first: then it does not matter in which order
  // the files of one request come.
  const sorted = request.files
    .filter(({ hash }) => !erased.has(hash))
    .toSorted((a, b) => Number(a.capturedAt === null) - Number(b.capturedAt === null));
  for (const file of sorted) {
    const { hash, name, capturedAt, utcOffset, displayable } = file;
    // The same content under another name adds nothing.
    const known = answers.get(hash);
    const giveBack = (photo: Draft) => {
      if (!file.giveBack || !photo.trashed) return;
      photo.trashed = false;
      photo.changed = true;
    };
    if (known) {
      const photo = drafts.find(({ id }) => id === known.photoId);
      if (photo) giveBack(photo);
      if (displayable || !drawable.get(hash)) continue;
      // A device has tried it. The first announcement had only guessed.
      drawable.set(hash, false);
      undrawable.push(hash);
      if (!photo) continue;
      photo.drawable -= 1;
      photo.displayable = photo.drawable > 0 || (photo.thumbnail ?? photo.preview) !== null;
      photo.changed = true;
      continue;
    }
    const ratio = file.ratio === null ? null : toThousandths(file.ratio);
    // Nobody has said that a photo in the trash should come back for this. Only
    // when the device had met it before, the file follows it there.
    let photo =
      drafts.find(({ id, trashed }) => trashed && id === file.belongsTo) ??
      findPhoto(
        file,
        drafts.filter(({ trashed }) => !trashed),
      ) ??
      (file.giveBack ? findPhoto(file, drafts) : null);
    if (photo) {
      giveBack(photo);
      if (photo.capturedAt === null && capturedAt !== null) {
        photo.takenAt = photo.capturedAt = capturedAt;
        photo.takenByCamera = true;
      }
      photo.utcOffset ??= utcOffset;
      photo.displayable ||= displayable;
      photo.ratio ??= ratio;
      photo.waiting += 1;
      photo.names.push(name);
      photo.drawable += Number(displayable);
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
        drawable: Number(displayable),
        capturedAt,
        sameImport: true,
        importKnown: false,
        isNew: true,
        trashed: false,
        countedIn: null,
        changed: true,
      };
      drafts.push(photo);
    }
    files.push({ ...file, photoId: photo.id });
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
  const imported = drafts.filter(({ sameImport, importKnown }) => sameImport && !importKnown);
  const trashed = new Set(drafts.filter((photo) => photo.trashed).map(({ id }) => id));
  const answer = ({ hash }: NewFile): AddedFile => {
    const gone = erased.get(hash);
    if (gone) {
      const nothing = { stored: false, thumbnail: false, preview: false };
      return { hash, photoId: gone, ...nothing, erased: true };
    }
    const added = answers.get(hash) as AddedFile;
    return trashed.has(added.photoId) ? { ...added, trashed: true } : added;
  };
  return ok({ files, undrawable, changed, imported, answers: request.files.map(answer) });
}

interface Plan {
  changed: Draft[];
  imported: Draft[];
  files: NewFileRow[];
  /** Hashes of known files that turned out to be impossible to draw. */
  undrawable: string[];
}

/** Writes the plan, unless anything has changed since `lastChange` was read. */
function write(
  DB: D1Database,
  { lastChange, importId }: { lastChange: number; importId: string },
  { changed, imported, files, undrawable }: Plan,
) {
  const months = new Map<number, number>();
  const count = (month: number, difference: number) =>
    months.set(month, (months.get(month) ?? 0) + difference);
  for (const { countedIn, takenAt, trashed } of changed) {
    if (countedIn !== null) count(countedIn, -1);
    if (!trashed) count(monthOf(takenAt), 1);
  }
  const run = (sql: string, rows: unknown[]) => DB.prepare(sql).bind(JSON.stringify(rows));
  return DB.batch([
    // Fails as a whole when another request was faster: `last_change` cannot be NULL.
    // Always uses at least one number, so that a request that only writes to
    // `imports` also makes the others read again.
    DB.prepare('UPDATE library SET last_change = CASE WHEN last_change = ?1 THEN ?2 END').bind(
      lastChange,
      lastChange + Math.max(changed.length, 1),
    ),
    run(
      INSERT_PHOTOS,
      changed.filter(({ isNew }) => isNew),
    ),
    run(
      `UPDATE photos SET change = value ->> 'change', taken_at = value ->> 'takenAt',
         taken_by_camera = value ->> 'takenByCamera', utc_offset = value ->> 'utcOffset',
         displayable = value ->> 'displayable', waiting = value ->> 'waiting',
         ratio = value ->> 'ratio', trashed_at = iif(value ->> 'trashed', trashed_at, NULL)
       FROM json_each(?) WHERE photos.id = value ->> 'id'`,
      changed.filter(({ isNew }) => !isNew),
    ),
    run(INSERT_FILES, files),
    run(
      'UPDATE files SET displayable = 0 WHERE hash IN (SELECT value FROM json_each(?))',
      undrawable,
    ),
    DB.prepare(
      `INSERT INTO imports (import_id, shot, photo_id)
       SELECT ?, value ->> 'shot', value ->> 'id' FROM json_each(?)`,
    ).bind(importId, JSON.stringify(imported)),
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
export async function tryAddFiles(env: Env, request: AddFiles): Promise<Result<AddedFile[]>> {
  const { DB } = env;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const state = await read(DB, request);
    const leaving = new Set(state.leaving);
    for (const { hash, erasing } of state.known) if (erasing) leaving.add(hash);
    const erased = erasedOf(request, state.taken);
    if (request.files.some(({ hash }) => leaving.has(hash) && !erased.has(hash))) {
      // Whoever has begun with that may be gone, and this device waits for it.
      const done = attempt < MAX_ATTEMPTS - 1 ? await tryEraseSome(env) : ok(null);
      return done.ok
        ? failure('DATABASE_BUSY', 'The same file is being deleted. Send it again.')
        : done;
    }
    const plan = tryPlan(request, state);
    if (!plan.ok) return plan;
    const { files, undrawable, changed, imported, answers } = plan.value;
    try {
      if (files.length + undrawable.length + changed.length + imported.length > 0) {
        await write(DB, { ...state, importId: request.importId }, plan.value);
      }
      return ok(answers);
    } catch (error) {
      if (!wasTooLate(error)) throw error;
    }
  }
  return failure('DATABASE_BUSY', 'Other devices keep changing the library.');
}
