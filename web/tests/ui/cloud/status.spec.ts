import type { Status } from '../../../../shared/api.ts';
import { test } from '../../cloud.ts';
import { choose, expect, open } from '../../fixtures.ts';

test('the Worker serves the edit page', async ({ page }) => {
  await open(page);
  const { photo } = await choose(page, 'white-xy.dng');
  expect(photo).not.toBeNull();
});

test('the Worker reaches its database and its file storage', async ({ request }) => {
  const response = await request.get('api/status');
  expect(response.status()).toBe(200);
  const status: Status = await response.json();
  expect(status).toMatchObject({ database: 'ok', storage: 'ok' });
});

test('an API address that does not exist never opens a page', async ({ page }) => {
  const response = await page.goto('api/nothing');
  expect(response?.status()).toBe(404);
  expect(await response?.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
});
