import { env } from 'cloudflare:workers';
import type { FakeLibrary } from '../../shared/testing/fake-library.ts';
import { COUNT_MONTHS, INSERT_FILES, INSERT_PHOTOS, SET_LAST_CHANGE } from '../src/library/sql.ts';

/** Puts a made-up library into the empty database. */
export async function fillLibrary({
  photos,
  files,
  months,
}: Omit<FakeLibrary, 'albums' | 'albumPhotos'>): Promise<void> {
  const STEP = 2000;
  const insert = async (sql: string, rows: unknown[]) => {
    for (let start = 0; start < rows.length; start += STEP) {
      const some = JSON.stringify(rows.slice(start, start + STEP));
      await env.DB.prepare(sql).bind(some).run();
    }
  };
  await env.DB.prepare(SET_LAST_CHANGE).bind(photos.length).run();
  await insert(INSERT_PHOTOS, photos);
  await insert(INSERT_FILES, files);
  await insert(COUNT_MONTHS, months);
}
