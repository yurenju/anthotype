// What only a browser can show about an import from Lightroom: SQLite reads a
// catalog in a worker, and the folders are still known after a reload.
import { assetOf } from '../../../src/lightroom/testing/catalog.ts';
import { logIn, test, withDatabase } from '../../cloud.ts';
import { expect } from '../../fixtures.ts';
import { answerPicker, putLightroomFolders } from '../../lightroom.ts';
import { drawJpeg, makeDng, openEmpty, waitUntilSafe } from '../../photos.ts';

test('photos come over from Lightroom with everything around them, also after a reload', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await logIn(page);
  await answerPicker(page);
  await openEmpty(page);
  const [morning, evening] = ['2026:12:24 09:00:00', '2026:12:24 18:30:05'];
  await putLightroomFolders(
    page,
    {
      photos: [
        {
          ...{ path: '2026/a.jpg', asset: assetOf(1), pick: 1, rating: 4 },
          // The file lies, and Lightroom shows it turned to the right.
          ...{ time: '2026-12-24T09:00:00', orientation: 'BC' },
        },
        { path: '2026/b.dng', asset: assetOf(2), time: '2026-12-24T18:30:05' },
        { path: '2026/gone.jpg', asset: assetOf(3), time: '2026-12-24T18:30:06' },
      ],
      albums: [{ name: 'Trip', photos: [0, 1], cover: 0 }],
    },
    {
      '2026/a.jpg': await drawJpeg(page, { exif: { capturedAt: morning } }),
      '2026/b.dng': makeDng({ capturedAt: evening }, 1000),
    },
  );

  await page.getByRole('button', { name: '選擇照片' }).click();
  await page.getByRole('button', { name: '從 Lightroom' }).click();
  const choice = page.getByRole('region', { name: '從 Lightroom 匯入' });
  expect(requests.some((url) => url.includes('sqlite'))).toBe(false);
  await choice.getByRole('button', { name: '選資料夾' }).first().click();
  await expect(choice).toContainText('My Catalog.lrcat');
  await choice.getByRole('button', { name: '選資料夾' }).click();
  await expect(choice.getByRole('alert')).toContainText('有 1 張不在這個資料夾');
  await choice.getByRole('button', { name: '先匯入找到的' }).click();
  await expect(choice.getByRole('heading', { level: 2 })).toHaveText('要匯入 2 張照片，1 本相簿');

  // The page closes before any original gets through.
  await page.route('**/api/files/*?photo=*', (route) => route.abort());
  await choice.getByRole('button', { name: '開始匯入' }).click();
  await expect(choice).toBeHidden();
  // It says at once how far it is.
  await expect(page.getByRole('dialog', { name: '備份' })).toContainText('從 Lightroom 匯入');
  await expect(page.locator('main button[data-photo]')).toHaveCount(2);
  await page.unroute('**/api/files/*?photo=*');
  await page.reload();
  const end = page.getByRole('dialog', { name: 'Lightroom 的照片匯入好了' });
  await expect(end).toContainText('2 張照片和 1 本相簿都在圖庫裡了。');
  await expect(end).toContainText('不在選的資料夾裡1 張');
  await end.getByRole('button', { name: '知道了' }).click();
  await expect(end).toBeHidden();
  await waitUntilSafe(page);
  await expect(page.locator('main button[data-photo]')).toHaveCount(2);
  const photos = withDatabase((database) =>
    database.prepare('SELECT flag, stars FROM photos ORDER BY taken_at').all(),
  );
  expect(photos.map((photo) => ({ ...photo }))).toEqual([
    { flag: 1, stars: 4 },
    { flag: 0, stars: 0 },
  ]);
  // Two in the album, and its cover stands upright by now: 3:2 has become 2:3.
  const [album] = withDatabase((database) =>
    database
      .prepare(
        `SELECT name, count(*) AS photos, edited_ratio, current FROM albums
         JOIN album_photos ON album_id = albums.id JOIN edits ON edits.photo_id = cover`,
      )
      .all(),
  );
  expect({ ...album }).toEqual({ name: 'Trip', photos: 2, edited_ratio: 667, current: 1 });
  // What was at the left is at the top.
  const turned = page.locator('main button[data-photo] img').last();
  const look = () =>
    turned.evaluate((image: HTMLImageElement) => {
      const { naturalWidth: width, naturalHeight: height } = image;
      const context = new OffscreenCanvas(width, height).getContext('2d');
      context?.drawImage(image, 0, 0);
      const [red = 0, , blue = 0] = context?.getImageData(width / 2, height / 8, 1, 1).data ?? [];
      return { isUpright: height > width, top: red > blue ? 'red' : 'blue' };
    });
  await expect.poll(look).toEqual({ isUpright: true, top: 'red' });
});
