import type { Page } from '@playwright/test';
import { LOCAL_SETUP_CODE } from '../../../../worker/src/login/setup-code.ts';
import {
  addAuthenticator,
  expireSessions,
  logIn,
  losePart,
  test,
  withDatabase,
} from '../../cloud.ts';
import { expect, openMenu } from '../../fixtures.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const loggedIn = (page: Page) => expect(page.getByRole('heading', { name: '圖庫' })).toBeVisible();

async function setUp(page: Page) {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: '第一次設定' })).toBeVisible();
  await page.getByLabel('設定碼').fill(LOCAL_SETUP_CODE);
  await button(page, '建立 passkey').click();
  await loggedIn(page);
}

test('from the first setup to the logout and back', async ({ page }) => {
  await addAuthenticator(page);
  await page.goto('./');
  await page.getByLabel('設定碼').fill('wrong');
  await button(page, '建立 passkey').click();
  await expect(page.getByRole('alert')).toContainText('設定碼不對');
  await setUp(page);
  // The session survives a reload.
  await page.reload();
  await loggedIn(page);

  await openMenu(page);
  await button(page, '登出').click();
  // The registration is closed now.
  await expect(page.getByLabel('設定碼')).toBeHidden();
  await button(page, '用 passkey 登入').click();
  await loggedIn(page);
});

test('a new setup code replaces the old passkey', { tag: '@once' }, async ({ page }) => {
  // This passkey comes from another code than the one of the Worker.
  await logIn(page);
  await page.goto('./');
  await loggedIn(page);
  await openMenu(page);
  await button(page, '登出').click();
  await button(page, '用 passkey 登入').click();
  await loggedIn(page);
  expireSessions();
  await page.reload();
  await expect(page.getByRole('heading', { name: '重新設定' })).toBeVisible();
  await page.getByLabel('設定碼').fill(LOCAL_SETUP_CODE);
  await button(page, '建立 passkey').click();
  await loggedIn(page);
  const passkeys = withDatabase((database) => database.prepare('SELECT * FROM passkeys').all());
  expect(passkeys).toHaveLength(1);
});

test(
  'a link adds another device once',
  { tag: '@once' },
  async ({ page, browser, baseURL, hasTouch }) => {
    await page.addInitScript(() => {
      navigator.share = async (data) => {
        Object.assign(window, { shared: data?.url });
      };
    });
    await logIn(page);
    await page.goto('./');
    await openMenu(page);
    await button(page, '新增裝置').click();
    await button(page, '驗證並產生連結').click();
    const link = await page.getByLabel('新增裝置的連結').inputValue();
    expect(link).toContain('/#device=');
    // Phones have a share sheet, where the link goes to another device directly.
    await expect(button(page, '分享')).toHaveCount(hasTouch ? 1 : 0);
    if (hasTouch) {
      await button(page, '分享').click();
      expect(await page.evaluate(() => (window as unknown as { shared: string }).shared)).toBe(
        link,
      );
    }

    const context = await browser.newContext({ baseURL: baseURL ?? '' });
    const other = await context.newPage();
    const requests: string[] = [];
    other.on('request', (request) =>
      requests.push(request.url() + JSON.stringify(request.headers())),
    );
    await addAuthenticator(other);
    await other.goto(link);
    await expect(other.getByRole('heading', { name: '加入這台裝置' })).toBeVisible();
    expect(other.url()).not.toContain('#');
    await button(other, '建立 passkey').click();
    await loggedIn(other);
    const token = link.split('=')[1] as string;
    expect(requests.length).toBeGreaterThan(3);
    expect(requests.join('\n')).not.toContain(token);

    // A tab that is already open notices the link too.
    await other.evaluate((hash) => {
      location.hash = hash;
    }, new URL(link).hash);
    await button(other, '建立 passkey').click();
    await expect(other.getByRole('alert')).toContainText('連結不能用了');
    await context.close();
  },
);

test(
  'an expired login is renewed over the page, which then goes on',
  { tag: '@once' },
  async ({ page }) => {
    await logIn(page);
    await page.goto('./');
    await openMenu(page);
    await button(page, '新增裝置').click();
    await page.evaluate(() => Object.assign(window, { memory: 'kept' }));
    expireSessions();
    await button(page, '驗證並產生連結').click();
    const dialog = page.getByRole('dialog', { name: '登入已經過期' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: '用 passkey 登入' }).click();
    await expect(dialog).toBeHidden();
    // Without another click.
    await expect(page.getByLabel('新增裝置的連結')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { memory: string }).memory)).toBe(
      'kept',
    );
  },
);

test('says what went wrong and lets try again', { tag: '@once' }, async ({ page, context }) => {
  const reader = await logIn(page);
  expireSessions();
  await page.goto('./');
  await button(page, '用現有的 passkey 登入').click();
  await reader.setVerified(false);
  await button(page, '用 passkey 登入').click();
  await expect(page.getByRole('alert')).toContainText('沒有完成 passkey 驗證');
  await context.setOffline(true);
  await button(page, '用 passkey 登入').click();
  await expect(page.getByRole('alert')).toContainText('連不到伺服器');
  await context.setOffline(false);
  await reader.setVerified(true);
  await button(page, '用 passkey 登入').click();
  await loggedIn(page);
});

test('a browser without passkeys learns about it', { tag: '@once' }, async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, 'PublicKeyCredential'));
  await page.goto('./');
  await expect(page.getByRole('alert')).toContainText('這個瀏覽器不能用 passkey');
});

test('a server that does not answer can be asked again', { tag: '@once' }, async ({ page }) => {
  await page.route('**/api/login', (route) => route.abort());
  await page.goto('./');
  await expect(page.getByRole('alert')).toContainText('連不到伺服器');
  await page.unroute('**/api/login');
  await button(page, '再試一次').click();
  await expect(page.getByLabel('設定碼')).toBeVisible();
});

test('the login can load later', { tag: '@parked' }, async ({ page }) => {
  const findPart = await losePart(page, 'LoginScreens');
  await page.goto('./');
  await expect(page.getByRole('alert')).toContainText('程式沒有載入');
  await findPart();
  await button(page, '再試一次').click();
  await expect(page.getByLabel('設定碼')).toBeVisible();
});

test(
  'a link for a new device survives when the page has to open again',
  { tag: '@once' },
  async ({ page }) => {
    await page.route('**/LoginScreens*', (route) => route.fulfill({ status: 404 }));
    await page.goto('./#device=some-token');
    await expect(page.getByRole('alert')).toContainText('程式沒有載入');
    expect(page.url()).not.toContain('#');
    const opensAgain = page.waitForEvent('load');
    await button(page, '再試一次').click();
    await opensAgain;
    await expect(page.getByRole('alert')).toContainText('程式沒有載入');
    expect(page.url()).not.toContain('#');
    await page.unroute('**/LoginScreens*');
    await button(page, '再試一次').click();
    await expect(page.getByRole('heading', { name: '加入這台裝置' })).toBeVisible();
  },
);

test(
  'is light, and other websites cannot put it into a frame',
  { tag: '@once' },
  async ({ page }) => {
    const files: string[] = [];
    page.on('request', (request) => files.push(request.url()));
    await logIn(page);
    const response = await page.goto('./');
    await loggedIn(page);
    expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(files.filter((file) => /wasm|engine|decoder|main/.test(file))).toEqual([]);
  },
);

test(
  'fits on a small phone with large enough buttons',
  { tag: '@parked' },
  async ({ page, hasTouch }) => {
    test.skip(!hasTouch, 'only for phones');
    await page.setViewportSize({ width: 360, height: 640 });
    const check = async () => {
      // A popup is measured before it gets its place.
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
      // All at once, because a part that has just loaded can replace a button.
      const controls = await page
        .locator('button:visible, a:visible, input:visible')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const { width, height } = element.getBoundingClientRect();
            return { name: element.outerHTML, smallest: Math.min(width, height) };
          }),
        );
      expect(controls.length).toBeGreaterThan(0);
      for (const { name, smallest } of controls) expect(smallest, name).toBeGreaterThanOrEqual(44);
    };
    await page.goto('./');
    await expect(page.getByLabel('設定碼')).toBeVisible();
    await check();
    await logIn(page);
    await page.goto('./');
    await openMenu(page);
    await check();
    await button(page, '新增裝置').click();
    await button(page, '驗證並產生連結').click();
    await expect(page.getByLabel('新增裝置的連結')).toBeVisible();
    // The menu below has faded out.
    await expect(page.locator('button', { hasText: '登出' })).toHaveCount(0);
    await check();
  },
);
