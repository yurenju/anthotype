import type { Status } from '../../../../shared/api.ts';
import { fillCloud, logIn, test } from '../../cloud.ts';
import { expect } from '../../fixtures.ts';

test('the Worker serves the page, its API and its storage', async ({ page, request }) => {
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
  // The last one is what devices with the old edit page still open.
  for (const address of ['./', './edit']) {
    await page.goto(address);
    await page.getByRole('button', { name: /^全部照片/ }).click();
    await expect(page.locator('main button[data-photo]')).toHaveCount(10);
  }
});
