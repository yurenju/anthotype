import { env, exports } from 'cloudflare:workers';
import { expect, test } from 'vitest';
import { createApp } from '../src/app.ts';

test('an unknown API address answers with an error, never with a page', async () => {
  for (const path of ['/api', '/api/', '/api/nothing', '/api/status/more']) {
    const response = await exports.default.fetch(`https://photos.example${path}`, {
      headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  }
});

test('answers of the API are not cached', async () => {
  const response = await exports.default.fetch('https://photos.example/api/status');
  expect(response.headers.get('cache-control')).toBe('no-store');
});

test('a bug answers with INTERNAL and keeps the details to itself', async () => {
  const app = createApp();
  app.get('/api/bug', () => {
    throw new TypeError('secret detail');
  });
  const response = await app.request('/api/bug', {}, env);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    error: { code: 'INTERNAL', stage: 'api', message: 'Something went wrong.' },
  });
  expect(response.headers.get('cache-control')).toBe('no-store');
});
