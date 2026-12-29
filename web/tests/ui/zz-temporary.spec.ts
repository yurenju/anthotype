import { expect, test } from '@playwright/test';

test('temporary: fails its first try', async ({ page }, info) => {
  await page.setContent('<p>one</p>');
  await expect(page.locator('p')).toHaveText(info.retry ? 'one' : 'two', { timeout: 500 });
});
