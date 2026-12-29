// Files for tests of the import. They are drawn here or come from samples/.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { type Exif, jpegWithExif, tiffWithExif } from '../../shared/testing/photo-files.ts';
import { samplePath } from './fixtures.ts';

export const sha256 = (content: Uint8Array): string =>
  createHash('sha256').update(content).digest('hex');

/** The left half has the first color and the right half the second one, as stored. */
export async function drawJpeg(
  page: Page,
  { width = 300, height = 200, left = '#c33', right = '#36c', exif = {} as Exif } = {},
): Promise<Buffer> {
  const base64 = await page.evaluate(
    async ({ width, height, left, right }) => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
      context.fillStyle = left;
      context.fillRect(0, 0, width, height);
      context.fillStyle = right;
      context.fillRect(width / 2, 0, width, height);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      const url = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(blob);
      });
      return url.slice(url.indexOf(',') + 1);
    },
    { width, height, left, right },
  );
  return Buffer.from(jpegWithExif(Buffer.from(base64, 'base64'), exif));
}

/**
 * A synthetic RAW. `padding` makes it as large as a real one, and different
 * each time: the storage of the Worker still has the files of earlier tests.
 */
export function makeDng(exif: Exif = {}, padding = 0): Buffer {
  const content = tiffWithExif(readFileSync(samplePath('neutral.dng')), exif);
  const file = Buffer.alloc(content.length + padding, randomBytes(8));
  file.set(content);
  return file;
}

export type Files = Record<string, Uint8Array>;

/** Writes them where a browser can choose them. The names may have folders. */
export function writeFiles(info: TestInfo, files: Files, folder = 'card'): string {
  const root = info.outputPath(folder);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

/** Imports all of them, like someone who chose them. */
export async function importFiles(page: Page, files: Record<string, Buffer>) {
  await page
    .getByLabel('要匯入的檔案')
    .first()
    .setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, buffer, mimeType: '' })));
  const confirm = page.getByRole('region', { name: '匯入' });
  await expect(confirm.getByRole('heading')).toHaveText(/^選了/);
  await confirm.getByRole('button', { name: /^匯入/ }).click();
}
/** The library of someone who is logged in. */
export async function openEmpty(page: Page) {
  await page.goto('./#all');
  await page.waitForFunction(() => window.__library?.getState().imports.uploading);
}
/** From the albums page, where a login and the menu of a phone lead. */
export const openAll = (page: Page) => page.getByRole('button', { name: /^全部照片/ }).click();
/** Everything is in the cloud. */
export const waitUntilSafe = (page: Page) =>
  page.waitForFunction(() => {
    const { local, imports, photos } = window.__library.getState();
    return photos && !imports.copying?.running && !imports.uploading?.busy && local === 0;
  });
