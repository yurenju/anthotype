// The steps of the photos. How devices use this is in shared/edits.ts.
import {
  type EditsBatch,
  isStepId,
  MAX_STEPS,
  type SendEdits,
  type SendSteps,
  type StoredEdits,
} from '../../../shared/edits.ts';
import { isTime } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { LAST_CHANGE, nextChange } from './changes.ts';
import { failure, invalid, unknownFile } from './failure.ts';
import { isHash, isId, isInteger, isObject, type Unknown } from './validate.ts';

/**
 * Characters of steps in one answer. SQLite makes the JSON, and D1 allows 2 MB
 * for one text, in which some characters take three bytes.
 */
const MAX_BATCH = 500_000;

interface EditsRow {
  photo: string;
  library: string;
  revision: number | null;
  write: string | null;
  steps: number;
  current: number;
  edited_at: number;
  pictured: string | null;
  /** The steps are for a RAW and this is none, or the other way round. */
  is_apart: 0 | 1;
}

/**
 * The numbers in the steps of a RAW mean something else for an image, so they
 * never mix. Files of the same kind share them. Not before the first write,
 * because until then nothing counts.
 */
const IS_APART = `ifnull(revision > 0
  AND (files.kind = 'raw') <> (SELECT edited.kind = 'raw' FROM files AS edited
                               WHERE edited.hash = edits.file), 0)`;

/** Null when the library does not know the file. */
async function find(DB: D1Database, hash: string): Promise<EditsRow | null> {
  if (!isHash(hash)) return null;
  return DB.prepare(
    `SELECT files.photo_id AS photo, (SELECT library_id FROM library) AS library, revision, write, steps, current, edited_at,
            pictured, ${IS_APART} AS is_apart
     FROM files JOIN photos ON photos.id = files.photo_id AND erase_at IS NULL
       LEFT JOIN edits ON edits.photo_id = files.photo_id WHERE hash = ?`,
  )
    .bind(hash)
    .first<EditsRow>();
}
const otherFile = () =>
  failure('EDITS_OF_OTHER_FILE', 'The steps of this photo are for its other file.');
const conflict = () => failure('EDITS_CONFLICT', 'Another device has written in the meantime.');

/** JSON, because the Worker does not have the time to read all steps. */
export async function tryReadEdits(
  DB: D1Database,
  hash: string,
  from = '0',
  known = '',
): Promise<Result<string>> {
  if (!/^\d{1,6}$/.test(from)) return invalid('This is not a position.');
  const row = await find(DB, hash);
  if (!row) return unknownFile();
  if (row.is_apart) return otherFile();
  const { library } = row;
  const answer = (batch: Omit<EditsBatch, 'steps' | 'library'>, steps: string) =>
    ok(`{"steps":${steps},${JSON.stringify({ library, ...batch }).slice(1)}`);
  if (!row.revision) {
    return answer(
      { revision: 0, write: null, current: 0, editedAt: 0, pictured: null, more: false },
      '[]',
    );
  }
  if (row.write && known.split(',').includes(row.write)) {
    const { revision, write, current, edited_at: editedAt, pictured } = row;
    return answer({ revision, write, current, editedAt, pictured, more: false }, '[]');
  }
  // Read together, or a write could come in between.
  const [edits, batch] = await DB.batch([
    DB.prepare(
      `SELECT revision, write, steps, current, edited_at, pictured FROM edits WHERE photo_id = ?`,
    ).bind(row.photo),
    // At least one step, however large it is.
    DB.prepare(
      `SELECT '[' || ifnull(group_concat(data, ',' ORDER BY position), '') || ']' AS steps,
              count(*) AS amount
       FROM (SELECT data, position, sum(length(data)) OVER (ORDER BY position) AS total
             FROM edit_steps WHERE photo_id = ?1 AND position >= ?2)
       WHERE total <= ?3 OR position = ?2`,
    ).bind(row.photo, Number(from), MAX_BATCH),
  ]);
  const now = edits?.results[0] as EditsRow | undefined;
  if (!now) return unknownFile();
  const [found] = (batch?.results ?? []) as { steps: string; amount: number }[];
  const { steps, amount } = found ?? { steps: '[]', amount: 0 };
  const { revision, write, current, edited_at: editedAt, pictured } = now;
  const more = Number(from) + amount < now.steps && amount > 0;
  return answer({ revision: revision ?? 0, write, current, editedAt, pictured, more }, steps);
}

const isSteps = (steps: unknown): steps is SendSteps['steps'] =>
  Array.isArray(steps) &&
  steps.every((step) => isObject(step) && isStepId((step as { id?: unknown }).id));

function tryReadRequest(body: unknown): Result<SendEdits> {
  const request = (body ?? {}) as Unknown<SendEdits>;
  const { write, after, keep, ids, steps, current, editedAt } = request;
  if (!isId(write) || (after !== null && !isId(after))) return invalid('A write needs an id.');
  if (!isSteps(steps)) return invalid('A step needs an id.');
  if (!Array.isArray(ids) || !ids.every(isStepId)) return invalid('These are not ids of steps.');
  if (!isInteger(keep, 0, MAX_STEPS) || !isInteger(keep + ids.length, 1, MAX_STEPS)) {
    return invalid(`A photo has 1 to ${MAX_STEPS} steps.`);
  }
  if (!isInteger(current, 0, keep + ids.length - 1)) return invalid('There is no such step.');
  if (!isTime(editedAt)) return invalid('This is not a time.');
  return ok(request as SendEdits);
}

/**
 * A row with revision 0 holds steps that have arrived early. Those of a RAW go
 * away when an image comes first, and the other way round: both begin with a
 * step of the same id. Whoever sent them is told that steps are missing.
 */
const prepareRow = (DB: D1Database, photo: string, file: string) => [
  DB.prepare(
    `DELETE FROM edits WHERE photo_id = ?1 AND revision = 0
       AND (SELECT kind = 'raw' FROM files WHERE hash = edits.file)
         <> (SELECT kind = 'raw' FROM files WHERE hash = ?2)`,
  ).bind(photo, file),
  DB.prepare(
    `INSERT INTO edits (photo_id, file, revision, steps, current, edited_at)
     VALUES (?, ?, 0, 0, 0, 0) ON CONFLICT DO NOTHING`,
  ).bind(photo, file),
];
/** What is there stays: the content of a step never changes. */
const addSteps = (DB: D1Database, photo: string, steps: SendSteps['steps']) =>
  DB.prepare(
    `INSERT INTO edit_steps (photo_id, id, data)
     SELECT ?, value ->> 'id', value FROM json_each(?) WHERE true ON CONFLICT DO NOTHING`,
  ).bind(photo, JSON.stringify(steps));

/** For steps that are too large for one request. */
export async function tryStageSteps(
  DB: D1Database,
  hash: string,
  body: unknown,
): Promise<Result<object>> {
  const { steps } = (body ?? {}) as Unknown<SendSteps>;
  if (!isSteps(steps)) return invalid('A step needs an id.');
  const row = await find(DB, hash);
  if (!row) return unknownFile();
  if (row.is_apart) return otherFile();
  await DB.batch([...prepareRow(DB, row.photo, hash), addSteps(DB, row.photo, steps)]);
  return ok({});
}

const stoppedAt = (error: unknown): string | undefined =>
  error instanceof Error
    ? error.message.match(/constraint failed: edits\.(revision|steps)\b/)?.[1]
    : undefined;

/** Everything or nothing. */
export async function tryStoreEdits(
  DB: D1Database,
  hash: string,
  body: unknown,
): Promise<Result<StoredEdits>> {
  const request = tryReadRequest(body);
  if (!request.ok) return request;
  const { write, after, keep, ids, steps, current, editedAt } = request.value;
  const row = await find(DB, hash);
  if (!row) return unknownFile();
  // The answer to the first try got lost.
  const { library } = row;
  const answer = ({ revision, pictured }: Pick<EditsRow, 'revision' | 'pictured'>) =>
    ok({ revision: revision ?? 0, library, pictured });
  if (row.is_apart) return otherFile();
  if (row.write === write) return answer(row);
  if (row.write !== after) return conflict();
  const { photo } = row;
  try {
    const results = await DB.batch<EditsRow>([
      ...prepareRow(DB, photo, hash),
      // NULL stops the transaction when another write was faster.
      DB.prepare(
        `UPDATE edits SET revision = CASE WHEN write IS ?2 THEN revision + 1 END, write = ?3,
           file = ?4, current = ?5, edited_at = ?6 WHERE photo_id = ?1`,
      ).bind(photo, after, write, hash, current, editedAt),
      addSteps(DB, photo, steps),
      DB.prepare('UPDATE edit_steps SET position = NULL WHERE photo_id = ? AND position >= ?').bind(
        photo,
        keep,
      ),
      DB.prepare(
        `UPDATE edit_steps SET position = ?2 + key FROM json_each(?3)
         WHERE photo_id = ?1 AND edit_steps.id = value`,
      ).bind(photo, keep, JSON.stringify(ids)),
      // Also steps that came early and are not needed. Whoever sent them did not
      // know this write, and has to start over.
      DB.prepare('DELETE FROM edit_steps WHERE photo_id = ? AND position IS NULL').bind(photo),
      // The same when a step is missing.
      DB.prepare(
        `UPDATE edits SET steps = CASE
           WHEN (SELECT count(*) FROM edit_steps WHERE photo_id = ?1) = ?2 THEN ?2 END
         WHERE photo_id = ?1`,
      ).bind(photo, keep + ids.length),
      DB.prepare(nextChange('true')),
      DB.prepare(`UPDATE photos SET change = ${LAST_CHANGE} WHERE id = ?`).bind(photo),
      DB.prepare('SELECT revision, pictured FROM edits WHERE photo_id = ?').bind(photo),
    ]);
    const now = results.at(-1)?.results[0];
    return now ? answer(now) : unknownFile();
  } catch (error) {
    const reason = stoppedAt(error);
    if (reason === 'steps') return failure('EDITS_INCOMPLETE', 'Some steps are missing.');
    if (reason !== 'revision') throw error;
    // It may have been the same request, sent twice.
    const now = await find(DB, hash);
    return now?.write === write ? answer(now) : conflict();
  }
}
