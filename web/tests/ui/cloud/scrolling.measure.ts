// Prints how smooth scrolling is, and how long a filter takes, with 22,000 photos. It checks nothing, because
// the numbers depend on the machine, so it only runs by `pnpm measure:scrolling`.
import { fillCloud, logIn, test, withDatabase } from '../../cloud.ts';
import { waitForList, waitForThumbnails } from '../../large-library.ts';

test('prints how smooth scrolling is', async ({ page }, info) => {
  await fillCloud();
  await logIn(page);
  await page.goto('./#all');
  await waitForList(page);
  await waitForThumbnails(page);
  const report = await page.evaluate(async () => {
    const scroller = document.querySelector('main') as HTMLElement;
    const gaps: number[] = [];
    let last = performance.now();
    const start = last;
    while (last - start < 3000) {
      // About as fast as a strong swipe.
      scroller.scrollTop += 60;
      const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    const at = (part: number) => Math.round(gaps[Math.floor(gaps.length * part)] as number);
    return { frames: Math.round((gaps.length / 3000) * 1000), median: at(0.5), slow: at(0.95) };
  });
  console.log(
    `${info.project.name}, scrolling: ${report.frames} frames a second, ` +
      `median ${report.median} ms, 95% below ${report.slow} ms`,
  );
});

test('prints how long another filter takes', async ({ page }, info) => {
  await fillCloud();
  // Half of them are kept, and every tenth one has four stars.
  withDatabase((database) =>
    database.exec('UPDATE photos SET flag = change % 2, stars = iif(change % 10 = 1, 4, 0)'),
  );
  await logIn(page);
  await page.goto('./#all');
  await waitForList(page);
  await waitForThumbnails(page);
  await page.getByRole('button', { name: '過濾' }).click();
  const dialog = page.getByRole('dialog', { name: '過濾' });
  for (const name of [/^保留/, '3 顆星以上', '不限', '清除過濾']) {
    const ms = await dialog.getByRole('button', { name }).evaluate(async (button) => {
      const start = performance.now();
      (button as HTMLElement).click();
      // The second frame begins when the first one has been drawn.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Math.round(performance.now() - start);
    });
    const { shown } = await page.evaluate(() => window.__library.getState());
    console.log(`${info.project.name}, filter ${name}: ${shown} photos after ${ms} ms`);
  }
});
