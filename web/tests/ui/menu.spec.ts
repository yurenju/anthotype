import {
  choose,
  expect,
  getState,
  open,
  openMenu,
  slider,
  test,
  waitUntilIdle,
} from '../fixtures.ts';

test('copied diagnostics have no private data', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  await choose(page, 'white-xy.dng');
  await choose(page, 'damaged.dng');
  await openMenu(page);
  await page.getByRole('button', { name: '複製診斷資訊' }).click();
  await expect(page.getByText('已複製')).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  const diagnostics = JSON.parse(text);
  expect(diagnostics.gpu.backend).toBe('webgpu');
  expect(diagnostics.photo.model).toBe('Synthetic');
  expect(diagnostics.params.version).toBe(1);
  expect(diagnostics.recentErrors[0].code).toBe('RAW_CORRUPT');

  expect(text).not.toContain('.dng');
  // Every field that describes the photo. Adding one means checking that it
  // tells nothing about the picture, the place or the file.
  expect(Object.keys(diagnostics.photo).sort()).toEqual([
    'baselineExposure',
    'height',
    'make',
    'model',
    'warnings',
    'whiteBalanceSource',
    'width',
  ]);
  expect(Object.keys(diagnostics).sort()).toEqual([
    'browser',
    'commit',
    'deviceLosses',
    'diagnosticsVersion',
    'gpu',
    'params',
    'photo',
    'recentErrors',
    'screen',
    'soak',
    'timings',
    'updateRate',
  ]);
});

test('the soak test reports its result and remembers an interruption', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const result = await page.evaluate(() => window.__anthotype.runSoak(1500));
  expect(result).toMatchObject({
    outcome: 'finished',
    backend: 'webgpu',
    deviceLosses: 0,
    errors: [],
  });
  expect(result.updates).toBeGreaterThan(5);
  expect(result.elapsedMs).toBeGreaterThanOrEqual(1500);
  // The edits from before the test are back.
  expect((await getState(page)).params.exposure).toBe(0);

  await openMenu(page);
  await page.getByRole('button', { name: '開始 5 分鐘測試' }).click();
  await expect(page.getByTestId('soak-status')).toContainText('測試中：0:01');
  // Nothing else can change the photo in the meantime.
  await expect(page.getByRole('slider').first()).toHaveAttribute('aria-disabled', 'true');
  await page.reload();
  await waitUntilIdle(page);
  await openMenu(page);
  await expect(page.getByTestId('soak-status')).toContainText('沒有跑完');
  const { soak } = await page.evaluate(() => window.__anthotype.getDiagnostics());
  expect(soak?.elapsedMs).toBeGreaterThanOrEqual(1000);
});

test('a slider touched during the soak test makes no step', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const exposure = await slider(page, '曝光');
  await page.evaluate(() => {
    const running = window.__anthotype.runSoak(1500);
    Object.assign(window, { running });
  });
  await exposure.click({ force: true });
  await page.keyboard.press('ArrowRight');
  await exposure.blur();
  await page.evaluate(() => (window as unknown as { running: Promise<unknown> }).running);
  const { history, params } = await getState(page);
  expect(history.steps).toHaveLength(1);
  expect(params).toEqual(history.steps[0]?.params);
});

test('the published page comes with its licenses', async ({ request }) => {
  test.skip(!process.env.ANTHOTYPE_TEST_BUILD, 'only the build has them');
  const text = await (await request.get('./licenses.txt')).text();
  expect(text).toContain('rawler');
  expect(text).toContain('react-dom');
  expect(text).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
});
