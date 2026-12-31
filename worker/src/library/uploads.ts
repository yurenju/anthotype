// How originals get into R2.
//
// The hash that a device sends only says what the content should be. R2 itself
// calculates the hash of everything that it stores under `originals/` and
// refuses it when it differs, which costs the Worker no CPU time. R2 can only
// do that for an object that arrives in one piece. So a large original is first
// put together from its parts under `uploads/` and then copied inside R2, and
// the copy is what gets checked.
//
// R2 gives a part a new ETag every time it arrives, and only takes the newest
// one when it puts the parts together. If the Worker stops before the new one
// is written down, or two sends of one part end in different order, the
// database is wrong. That must only cost sending parts again: a part that
// arrives again is forgotten first, and when R2 still refuses a part, all are
// forgotten, but the upload goes on.
//
// The database learns about an original last. A crash before that leaves the
// file "waiting", and any retry finds what is already done:
// - after the last part: R2 has all parts, `complete` runs again.
// - after R2 put them together: the parts are gone, but the object is there.
// - after the copy: the original is there, so it only has to be written down.
import {
  PART_SIZE,
  partCount,
  partSize,
  type StartUpload,
  type Upload,
} from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Env } from '../env.ts';
import { LAST_CHANGE, nextChange } from './changes.ts';
import { tryRemoveStray } from './erase.ts';
import { erased, failure, invalid, unknownFile } from './failure.ts';
import { originalKey, tryStorage, uploadKey } from './storage.ts';
import { isHash, isId } from './validate.ts';

const DAY = 24 * 60 * 60_000;
/** R2 forgets unfinished uploads after seven days. */
const LIFETIME = 6 * DAY;

const STORED: Upload = { state: 'stored' };

interface FileRow {
  photo_id: string;
  name: string;
  size: number;
  modified_at: number;
  stored_at: number | null;
}
export interface UploadRow {
  id: string;
  hash: string;
  r2_id: string;
  parts: string;
}

/** Not one of a photo that is being erased: that must never count as stored. */
const findFile = (DB: D1Database, hash: string) =>
  DB.prepare(
    `SELECT photo_id, files.name, size, modified_at, stored_at
     FROM files JOIN photos ON photos.id = photo_id WHERE hash = ? AND erase_at IS NULL`,
  )
    .bind(hash)
    .first<FileRow>();
/**
 * Why there is no such file. The device sends the id of the photo that it has
 * announced, so that it can hear that it must not do so again.
 */
async function explainMissing(DB: D1Database, hash: string, photo: unknown) {
  const gone = await DB.prepare(
    `SELECT 1 FROM photos WHERE (deleted OR erase_at IS NOT NULL)
       AND id IN (?1, (SELECT photo_id FROM files WHERE hash = ?2))`,
  )
    .bind(isId(photo) ? photo : null, hash)
    .first();
  return gone ? erased() : unknownFile();
}
const findUpload = (DB: D1Database, id: string) =>
  DB.prepare('SELECT id, hash, r2_id, parts FROM uploads WHERE id = ?').bind(id).first<UploadRow>();

const gone = () => failure('UPLOAD_GONE', 'This upload is over.');

const partsOf = ({ parts }: UploadRow): R2UploadedPart[] =>
  Object.entries(JSON.parse(parts) as Record<string, string>)
    .map(([number, etag]) => ({ partNumber: Number(number), etag }))
    .toSorted((a, b) => a.partNumber - b.partNumber);
const open = (upload: UploadRow): Upload => ({
  state: 'open',
  parts: partsOf(upload).map(({ partNumber }) => partNumber),
});

/**
 * Writes down that the original is safe. Only call it when R2 has the object
 * under `originals/`. Doing it again changes nothing. Resolves to the photo that
 * has the file now, or null when none keeps it.
 *
 * `photo` had it when this request began. If that one has been erased since
 * then, the object may be gone again. So another photo that has got the same
 * file by now needs an upload of its own. And while it is being erased, the
 * file has to stay "waiting", or erase.ts would not look for the object later.
 */
async function markStored(DB: D1Database, hash: string, photo: string): Promise<string | null> {
  const file = `FROM files JOIN photos ON photos.id = photo_id
    WHERE hash = ?1 AND photo_id = ?2 AND stored_at IS NULL AND erase_at IS NULL`;
  const results = await DB.batch([
    DB.prepare(nextChange(`EXISTS (SELECT 1 ${file})`)).bind(hash, photo),
    DB.prepare(
      `UPDATE photos SET change = ${LAST_CHANGE}, waiting =
         (SELECT count(*) FROM files WHERE photo_id = photos.id AND stored_at IS NULL AND hash <> ?1)
       WHERE id = (SELECT photo_id ${file})`,
    ).bind(hash, photo),
    DB.prepare(`UPDATE files SET stored_at = ?3 WHERE hash = (SELECT hash ${file})`).bind(
      hash,
      photo,
      Date.now(),
    ),
    DB.prepare(
      `SELECT photo_id FROM files JOIN photos ON photos.id = photo_id
       WHERE hash = ? AND erase_at IS NULL`,
    ).bind(hash),
  ]);
  return (results[3]?.results[0] as { photo_id: string } | undefined)?.photo_id ?? null;
}

/** Writes down that the original is safe, or takes it away again if nobody wants it anymore. */
async function tryKeep(env: Env, hash: string, { photo_id }: FileRow): Promise<Result<Upload>> {
  const owner = await markStored(env.DB, hash, photo_id);
  if (owner === photo_id) return ok(STORED);
  // It keeps the object if another photo has the file.
  const removed = await tryRemoveStray(env, hash);
  if (!removed.ok) return removed;
  return owner === null ? erased() : unknownFile();
}

/** The names are also in the database, but this helps if that is ever lost. */
const metadata = (file: FileRow) => ({
  // R2 only takes ASCII here.
  name: encodeURIComponent(file.name),
  modified: new Date(file.modified_at).toISOString(),
});

const tryStore = (
  { FILES }: Env,
  hash: string,
  file: FileRow,
  content: ReadableStream | string,
): Promise<Result<R2Object>> =>
  tryStorage(() =>
    FILES.put(originalKey(hash), content, { sha256: hash, customMetadata: metadata(file) }),
  );

/** Whether a request has exactly as many bytes as expected. The network layer enforces the header. */
const hasSize = (request: Request, size: number): boolean =>
  request.headers.get('content-length') === String(size);

/** A small original, in one request. */
export async function tryStoreFile(
  env: Env,
  hash: string,
  photo: string | undefined,
  request: Request,
): Promise<Result<Upload>> {
  if (!isHash(hash)) return unknownFile();
  const file = await findFile(env.DB, hash);
  if (!file) return explainMissing(env.DB, hash, photo);
  if (file.stored_at !== null) return ok(STORED);
  if (file.size > PART_SIZE) return invalid('Send large files in parts.');
  if (!hasSize(request, file.size)) return failure('UPLOAD_CORRUPT', 'The size is wrong.');
  const stored = await tryStore(env, hash, file, request.body ?? '');
  return stored.ok ? tryKeep(env, hash, file) : stored;
}

/** Removes everything that an upload has left in R2, and then its row. */
export async function tryRemove(
  env: Env,
  upload: Pick<UploadRow, 'id' | 'r2_id'>,
): Promise<Result<null>> {
  const key = uploadKey(upload.id);
  const aborted = await tryStorage(() =>
    env.FILES.resumeMultipartUpload(key, upload.r2_id).abort(),
  );
  if (!aborted.ok && aborted.error.code !== 'UPLOAD_GONE') return aborted;
  const deleted = await tryStorage(() => env.FILES.delete(key));
  if (!deleted.ok) return deleted;
  await env.DB.prepare('DELETE FROM uploads WHERE id = ?').bind(upload.id).run();
  return ok(null);
}

/** Removes a few uploads that nobody has finished. The table is always small. */
async function sweep(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    'SELECT id, r2_id FROM uploads WHERE created_at < ? LIMIT 3',
  )
    .bind(Date.now() - LIFETIME)
    .all<UploadRow>();
  for (const upload of results) {
    const removed = await tryRemove(env, upload);
    // The next upload tries again.
    if (!removed.ok) return;
  }
}

/** Starts an upload, or says what has arrived so far. */
export async function tryStartUpload(env: Env, id: string, body: unknown): Promise<Result<Upload>> {
  const { hash, photo } = (body ?? {}) as { [K in keyof StartUpload]?: unknown };
  if (!isHash(hash)) return invalid('There is no hash.');
  const { DB, FILES } = env;
  await sweep(env);
  const file = await findFile(DB, hash);
  if (!file) return explainMissing(DB, hash, photo);
  if (file.stored_at !== null) return ok(STORED);
  const existing = await findUpload(DB, id);
  if (existing) return existing.hash === hash ? ok(open(existing)) : gone();
  if (file.size <= PART_SIZE) return invalid('Send small files in one piece.');
  // R2 has checked it, but the Worker stopped before it could write that down.
  const original = await tryStorage(() => FILES.head(originalKey(hash)));
  if (!original.ok) return original;
  if (original.value) return tryKeep(env, hash, file);
  const created = await tryStorage(() => FILES.createMultipartUpload(uploadKey(id)));
  if (!created.ok) return created;
  const row = await DB.prepare(
    // Erasing looks for uploads only once, after it has begun.
    `INSERT INTO uploads (id, hash, r2_id, created_at)
     SELECT ?, hash, ?, ? FROM files JOIN photos ON photos.id = photo_id
     WHERE hash = ? AND erase_at IS NULL
     ON CONFLICT DO NOTHING RETURNING id`,
  )
    .bind(id, created.value.uploadId, Date.now(), hash)
    .first();
  if (row) return ok({ state: 'open', parts: [] });
  // The same request came twice at once, and the other one was faster. Or
  // someone is erasing the photo.
  const aborted = await tryStorage(() => created.value.abort());
  if (!aborted.ok) console.warn('An empty upload stays until R2 forgets it.');
  const winner = await findUpload(DB, id);
  return winner?.hash === hash ? ok(open(winner)) : gone();
}

/** Stores one part. Sending it again replaces it. */
export async function tryStorePart(
  { DB, FILES }: Env,
  id: string,
  number: number,
  request: Request,
): Promise<Result<null>> {
  const upload = await DB.prepare(
    `SELECT r2_id, size, parts FROM uploads JOIN files ON files.hash = uploads.hash WHERE id = ?`,
  )
    .bind(id)
    .first<{ r2_id: string; size: number; parts: string }>();
  if (!upload) return gone();
  const size = Number.isInteger(number) && number >= 1 ? partSize(upload.size, number) : 0;
  if (size === 0) return invalid('There is no such part.');
  const { body } = request;
  if (!body || !hasSize(request, size)) return failure('UPLOAD_CORRUPT', 'The size is wrong.');
  if (Object.hasOwn(JSON.parse(upload.parts) as object, String(number))) {
    await DB.prepare(
      `UPDATE uploads SET parts = json_remove(parts, '$."' || ? || '"') WHERE id = ?`,
    )
      .bind(String(number), id)
      .run();
  }
  const part = await tryStorage(() =>
    FILES.resumeMultipartUpload(uploadKey(id), upload.r2_id).uploadPart(number, body),
  );
  if (!part.ok) return part;
  // In one statement, because several parts arrive at the same time.
  const { meta } = await DB.prepare(
    `UPDATE uploads SET parts = json_set(parts, '$."' || ? || '"', ?) WHERE id = ?`,
  )
    .bind(String(number), part.value.etag, id)
    .run();
  return meta.changes === 0 ? gone() : ok(null);
}

/** Puts the parts together, has R2 check the result and only then counts it as backed up. */
export async function tryCompleteUpload(env: Env, id: string): Promise<Result<Upload>> {
  const { DB, FILES } = env;
  const upload = await findUpload(DB, id);
  if (!upload) return gone();
  const file = await findFile(DB, upload.hash);
  if (!file) return explainMissing(DB, upload.hash, null);
  if (file.stored_at === null) {
    const parts = partsOf(upload);
    if (parts.length !== partCount(file.size)) {
      return failure('UPLOAD_INCOMPLETE', 'Some parts are missing.');
    }
    const key = uploadKey(id);
    const whole = await tryStorage(async () => {
      const done = await FILES.head(key);
      // R2 compares the ETag of every part.
      return done ?? FILES.resumeMultipartUpload(key, upload.r2_id).complete(parts);
    });
    // R2 does not have the parts. But if this request came twice at once, the
    // other one may have put them together.
    const problem = whole.ok ? null : whole.error.code;
    if (!whole.ok && problem !== 'UPLOAD_GONE' && problem !== 'UPLOAD_INCOMPLETE') return whole;
    const content = await tryStorage(() => FILES.get(key));
    if (!content.ok) return content;
    if (!content.value) {
      const current = await findFile(DB, upload.hash);
      if (current?.stored_at) return ok(STORED);
      if (!whole.ok && problem === 'UPLOAD_INCOMPLETE') {
        // R2 does not say which part it means.
        const { meta } = await DB.prepare(`UPDATE uploads SET parts = '{}' WHERE id = ?`)
          .bind(id)
          .run();
        return meta.changes === 0 ? gone() : whole;
      }
      // The whole upload is unknown, so only a new one can help.
      const removed = await tryRemove(env, upload);
      return removed.ok ? gone() : removed;
    }
    const stored =
      content.value.size === file.size
        ? await tryStore(env, upload.hash, file, content.value.body)
        : failure('UPLOAD_CORRUPT', 'The size is wrong.');
    if (!stored.ok) {
      if (stored.error.code !== 'UPLOAD_CORRUPT') return stored;
      // Nobody knows which part is wrong, so all of them have to come again.
      const removed = await tryRemove(env, upload);
      return failed(removed.ok ? stored.error : removed.error);
    }
    const kept = await tryKeep(env, upload.hash, file);
    if (!kept.ok) {
      // Its parts were put together after someone had looked for them.
      const removed = await tryRemove(env, upload);
      return removed.ok ? kept : removed;
    }
  }
  // The original is safe. What is left behind now, `sweep` removes later.
  const removed = await tryRemove(env, upload);
  if (!removed.ok) console.warn('The parts of a finished upload stay for now.');
  return ok(STORED);
}

export async function tryCancelUpload(env: Env, id: string): Promise<Result<null>> {
  const upload = await findUpload(env.DB, id);
  return upload ? tryRemove(env, upload) : ok(null);
}
