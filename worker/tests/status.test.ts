import { env, exports } from 'cloudflare:workers';
import { afterEach, expect, test, vi } from 'vitest';
import app from '../src/index.ts';

const start = Date.UTC(2026, 0, 1);
const getStatus = () => exports.default.fetch('https://photos.example/api/status');
const files = async () => (await env.FILES.list()).objects;

afterEach(() => vi.useRealTimers());

test('the status comes from really using the database and the file storage', async () => {
  vi.setSystemTime(start);
  const response = await getStatus();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ database: 'ok', storage: 'ok', checkedAt: start });

  expect(await files()).toHaveLength(1);
  const { results } = await env.DB.prepare('SELECT * FROM status_check').all();
  expect(results).toMatchObject([{ checked_at: start, storage_ok: 1 }]);
});

test('strangers cannot cause more than one check a minute', async () => {
  vi.setSystemTime(start);
  await Promise.all(Array.from({ length: 5 }, getStatus));
  const [first] = await files();

  vi.setSystemTime(start + 59_000);
  expect(await (await getStatus()).json()).toMatchObject({ checkedAt: start });
  expect((await files())[0]?.version).toBe(first?.version);

  vi.setSystemTime(start + 60_000);
  expect(await (await getStatus()).json()).toMatchObject({ checkedAt: start + 60_000 });
  expect((await files())[0]?.version).not.toBe(first?.version);
  expect(await files()).toHaveLength(1);
});

test('a database without tables is reported, without details', async () => {
  await env.DB.exec('DROP TABLE status_check');
  const response = await getStatus();
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    error: { code: 'DATABASE_FAILED', stage: 'status', message: 'The database did not answer.' },
  });
});

test('a broken file storage is reported, also by the answers in between', async () => {
  const broken = { put: () => Promise.reject(new Error('secret detail')) } as unknown as R2Bucket;
  for (let request = 0; request < 2; request++) {
    const response = await app.request('/api/status', {}, { DB: env.DB, FILES: broken });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: {
        code: 'STORAGE_FAILED',
        stage: 'status',
        message: 'The file storage did not answer.',
      },
    });
  }
});
