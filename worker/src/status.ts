import type { Status } from '../../shared/api.ts';
import { AppError, type ErrorCode } from '../../shared/errors.ts';
import { failed, ok, type Result } from '../../shared/result.ts';
import type { Env } from './env.ts';

// Anyone may ask for the status, also before the first login. So however often
// they ask, it writes at most this often and always to the same places.
const CHECK_EVERY_MS = 60_000;
const FILE = 'status/check';

interface Check {
  checked_at: number;
  storage_ok: 0 | 1 | null;
}

const failure = (code: ErrorCode, message: string) =>
  failed(new AppError({ code, stage: 'status', message }));

/** Writes to the database and the file storage and reads it back. */
export async function tryCheckStatus({ DB, FILES }: Env): Promise<Result<Status>> {
  let check: Check | null;
  try {
    const now = Date.now();
    const read = DB.prepare('SELECT checked_at, storage_ok FROM status_check');
    check = await read.first<Check>();
    if (!check || check.checked_at <= now - CHECK_EVERY_MS) {
      // Of several requests at the same time, only one gets to check.
      const mine = await DB.prepare(
        `INSERT INTO status_check (id, checked_at) VALUES (1, ?1)
         ON CONFLICT (id) DO UPDATE SET checked_at = ?1 WHERE checked_at <= ?2
         RETURNING id`,
      )
        .bind(now, now - CHECK_EVERY_MS)
        .first();
      if (mine) {
        const works = await storageWorks(FILES);
        await DB.prepare('UPDATE status_check SET storage_ok = ?').bind(Number(works)).run();
      }
      check = await read.first<Check>();
    }
  } catch (error) {
    console.error(error);
    return failure('DATABASE_FAILED', 'The database did not answer.');
  }
  if (!check) return failure('DATABASE_FAILED', 'The database did not answer.');
  if (check.storage_ok === 0) return failure('STORAGE_FAILED', 'The file storage did not answer.');
  return ok({
    database: 'ok',
    storage: check.storage_ok === null ? 'checking' : 'ok',
    checkedAt: check.checked_at,
  });
}

async function storageWorks(files: R2Bucket): Promise<boolean> {
  const written = crypto.randomUUID();
  try {
    await files.put(FILE, written);
    return (await (await files.get(FILE))?.text()) === written;
  } catch (error) {
    console.error(error);
    return false;
  }
}
