// Prints how smooth scrolling is with 22,000 photos. It checks nothing, because
// the numbers depend on the machine, so it only runs by `pnpm measure:scrolling`.
import { fillCloud, logIn, test } from '../../cloud.ts';
import { waitForList, waitForThumbnails } from '../../large-library.ts';

test('prints how smooth scrolling is', async ({ page }, info) => {
  await fillCloud();
  await logIn(page);
  await page.goto('./');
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
