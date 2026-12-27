import type { Status } from '../../../../shared/api.ts';
import { fillCloud, logIn, test } from '../../cloud.ts';
import { choose, expect, openMenu, waitUntilIdle } from '../../fixtures.ts';

test('the Worker serves both pages, its API and its storage', async ({ page, request }) => {
  const response = await request.get('api/status');
  expect(response.status()).toBe(200);
  const status: Status = await response.json();
  expect(status).toMatchObject({ database: 'ok', storage: 'ok' });
  // An address of the API that does not exist never opens a page.
  const nothing = await page.goto('api/nothing');
  expect(nothing?.status()).toBe(404);
  expect(await nothing?.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });

  await fillCloud({ photos: 10 });
  await logIn(page);
  await page.goto('./');
  await openMenu(page);
  await page.getByRole('link', { name: '修單張照片' }).click();
  await waitUntilIdle(page);
  expect((await choose(page, 'white-xy.dng')).photo).not.toBeNull();
  await openMenu(page);
  await page.getByRole('link', { name: '回到圖庫' }).click();
  await expect(page.locator('main button[data-photo]')).toHaveCount(10);
});
